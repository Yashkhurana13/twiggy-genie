import { randomUUID } from 'node:crypto';
import { and, eq, isNull, lte, or, sql } from 'drizzle-orm';
import type { ModelMessage } from 'ai';
import { db, type Tx } from '@/db/client';
import { conversations } from '@/db/schema';
import { mergeRules, type OrderRulesInput } from '@/core/guardrails';
import type { CartOut, DishOut, OrderOut, PreviewOut, RestaurantOut } from '@/core/schemas';
import { NO_RULES, type OrderRules } from '@/core/types';
import { readLimits, readPrices } from './limits';
import type { SearchOut } from '@/core/catalogue';
import type { PendingQuestion } from './questions';
import type { ReplyLanguage } from './prompt';
import type { Memory } from './memory';

export type SavedDish = { dish: DishOut; restaurant: RestaurantOut; eta_minutes: number };
export type Option = SavedDish & { reason: string; quantity?: number };
export type RecentMessage = { role: 'user' | 'assistant' | 'tool'; text: string; name?: string; seq?: number; at?: string; placed_dishes?: string[] };
export type Pending = { preview: PreviewOut; stage: 'first' | 'second'; bill: string };
export type Conversation = {
  nextSequence: number; takenSequence: number; chatId: string; chatStartSequence: number;
  lastCartChange: { action: 'added' | 'removed' | 'changed'; name: string; quantity: number } | null;
  memory?: Memory;
  speech: string;
  pendingQuestion: PendingQuestion | null; lastPlacedOrderId: string | null;
  nothingFound: boolean; searchFeedback: Pick<SearchOut, 'reason' | 'relax_filter'> | null;
  messages: RecentMessage[]; rules: OrderRules; language: ReplyLanguage; options: Option[];
  dishes: SavedDish[]; latestOrder: OrderOut | null; clarifyStreak: number; pending: Pending | null;
};
export type VisibleConversation = {
  messages: RecentMessage[]; options: Option[]; question: Pick<PendingQuestion, 'question' | 'choices'> | null; preview: Pending | null; cart: CartOut; order: OrderOut | null;
};

export function freshConversation(): Conversation {
  return { nextSequence: 0, takenSequence: 0, chatId: randomUUID(), chatStartSequence: 0, lastCartChange: null, speech: '', pendingQuestion: null, lastPlacedOrderId: null, nothingFound: false, searchFeedback: null, messages: [], rules: { diets: [], allergens: [], maxTotal: null }, language: 'english', options: [], dishes: [], latestOrder: null, clarifyStreak: 0, pending: null };
}

export function readTurnRules(state: Conversation, text: string): boolean {
  const { diets = [], ...input } = readLimits(text);
  const vegan = /\bvegan\b|वीगन/u.test(text.toLowerCase()) && !/\b(?:not|no)\s+vegan\b/i.test(text);
  state.rules = mergeRules(state.rules, input);
  for (const diet of diets) state.rules = mergeRules(state.rules, { diet });
  if (vegan) state.rules = mergeRules(state.rules, { diet: 'veg', exclude_allergens: ['dairy', 'egg'] });
  const previewRules = state.pending?.preview.rules;
  if (previewRules && (state.rules.diets.some(diet => !previewRules.diets.includes(diet)) ||
    state.rules.allergens.some(allergen => !previewRules.allergens.includes(allergen)) ||
    (state.rules.maxTotal !== null && state.rules.maxTotal !== previewRules.max_total))) {
    state.pending = null;
  }
  return vegan;
}

function userPrices(state: Conversation): ReturnType<typeof readPrices> {
  const prices: ReturnType<typeof readPrices> = {};
  for (const message of recentTextMessages(state)) {
    if (message.role === 'user') Object.assign(prices, readPrices(message.text));
  }
  return prices;
}

/** Used for per-dish search caps: an unrelated number is never price evidence. */
export function userSaidNumber(state: Conversation, value: number | undefined): boolean {
  const prices = userPrices(state);
  return value !== undefined && value === (prices.max_price ?? prices.max_total);
}

/** User words own diets and budgets. Model allergen exclusions only tighten safety. */
export function mergeToolRules(state: Conversation, input: OrderRulesInput): OrderRulesInput {
  const cap = input.max_total;
  const old = state.rules.maxTotal;
  state.rules = mergeRules(state.rules, { exclude_allergens: input.exclude_allergens,
    // readTurnRules owns an existing cap, even if retained history is older.
    max_total: old === null && cap !== undefined && cap === userPrices(state).max_total ? cap : undefined });
  const { diets, allergens, maxTotal } = state.rules;
  const diet = diets.includes('jain') ? 'jain' : diets.includes('veg') ? 'veg' : diets.includes('eggetarian') ? 'eggetarian' : diets[0];
  return { ...(diet ? { diet } : {}), ...(allergens.length ? { exclude_allergens: allergens } : {}), ...(maxTotal !== null ? { max_total: maxTotal } : {}) };
}

export function addMessage(state: Conversation, message: RecentMessage): void {
  if (message.role === 'assistant') state.lastPlacedOrderId = null;
  state.nextSequence = Math.max(state.nextSequence ?? 0, ...state.messages.map(m => m.seq ?? 0)) + 1;
  state.messages = retainedMessages([...state.messages, { ...message, seq: state.nextSequence, at: message.at ?? new Date().toISOString(), text: message.text.slice(0, message.role === 'tool' ? 240 : 2000) }], state.takenSequence);
}

export function trimDishes(state: Conversation, cart: CartOut): void {
  const ids = new Set(state.dishes.map(row => row.dish.id));
  const missingOptions = state.options.filter(row => !ids.has(row.dish.id));
  const rows = [...missingOptions, ...state.dishes];
  const pinned = new Set([...state.options.map(row => row.dish.id), ...cart.items.map(item => item.dish.id)]);
  state.dishes = rows.filter((row, index) => index >= rows.length - 60 || pinned.has(row.dish.id));
}

export function recentTextMessages(state: Conversation): RecentMessage[] {
  return state.messages.filter(message => message.role !== 'tool').slice(-12);
}

function retainedMessages(messages: RecentMessage[], taken = Infinity): RecentMessage[] {
  let chat = 0; let tools = 0;
  return messages.slice().reverse().filter(message => message.role === 'tool' ? ++tools <= 12 || (!!message.placed_dishes?.length && (message.seq ?? 0) > taken) : ++chat <= 40 || (message.seq ?? 0) > taken).reverse();
}

export function modelMessages(state: Conversation): ModelMessage[] {
  const text = state.messages.filter(message => message.role !== 'tool');
  const through = state.memory?.conversation_summary?.through ?? 0;
  const unsummarised = text.findIndex(message => (message.seq ?? 0) > through);
  let start = Math.min(unsummarised < 0 ? text.length : unsummarised, Math.max(0, text.length - 12));
  while (start > 0 && text[start].role !== 'user') start--;
  const history = text.slice(start);
  const latestUser = history.map(message => message.role).lastIndexOf('user');
  const messages: ModelMessage[] = history.slice(0, latestUser + 1).slice(-40)
    .map(message => ({ role: message.role as 'user' | 'assistant', content: message.text }));
  while (messages.length > 1 && Buffer.byteLength(JSON.stringify(messages), 'utf8') > 8000) messages.shift();
  while (messages.length && messages[0].role !== 'user') messages.shift();
  return messages;
}

export function visibleConversation(state: Conversation, cart: CartOut): VisibleConversation {
  return { messages: state.messages.filter((message) => message.role !== 'tool'), options: state.options, question: state.pendingQuestion ? { question: state.pendingQuestion.question, choices: state.pendingQuestion.choices } : null, preview: state.pending, cart, order: state.latestOrder };
}

function fromRow(row: typeof conversations.$inferSelect): Conversation {
  const facts = row.known_facts as { speech?: string; dishes?: SavedDish[]; latestOrder?: OrderOut | null; nothingFound?: boolean; searchFeedback?: Conversation['searchFeedback']; pendingQuestion?: PendingQuestion | null; lastPlacedOrderId?: string | null; nextSequence?: number; takenSequence?: number; chatId?: string; chatStartSequence?: number; lastCartChange?: Conversation['lastCartChange'] };
  const pending = row.pending_confirmation as Pending | null;
  const messages = (row.messages as RecentMessage[]).map((message, index) => ({ ...message, seq: message.seq ?? index + 1, at: message.at ?? row.updated_at.toISOString() }));
  return {
    nextSequence: Math.max(facts.nextSequence ?? 0, ...messages.map(m => m.seq)), takenSequence: facts.takenSequence ?? 0, chatId: facts.chatId ?? randomUUID(), chatStartSequence: facts.chatStartSequence ?? 0, lastCartChange: facts.lastCartChange ?? null,
    speech: typeof facts.speech === 'string' ? facts.speech : '',
    pendingQuestion: facts.pendingQuestion ?? null, lastPlacedOrderId: facts.lastPlacedOrderId ?? null,
    nothingFound: facts.nothingFound ?? false, searchFeedback: facts.searchFeedback ?? null,
    messages, rules: row.order_rules, language: row.reply_language as ReplyLanguage,
    options: row.options as Option[], dishes: facts.dishes ?? [], latestOrder: facts.latestOrder ?? null,
    clarifyStreak: row.clarify_streak, pending: typeof pending?.bill === 'string' && pending.bill.length > 0 && pending.bill.length <= 100 ? pending : null,
  };
}

export class ConversationBusy extends Error {
  constructor() { super('I’m still finishing your last message. Please wait a moment and try again.'); }
}
export class LockLost extends Error {}

export async function takeConversation(userId: string) {
  await db.insert(conversations).values({ user_id: userId }).onConflictDoNothing();
  const owner = randomUUID();
  const [row] = await db.update(conversations).set({ lock_owner: owner, lock_expires_at: sql`clock_timestamp() + interval '60 seconds'` })
    .where(and(eq(conversations.user_id, userId), or(isNull(conversations.lock_owner), lte(conversations.lock_expires_at, sql`clock_timestamp()`))))
    .returning();
  if (!row) throw new ConversationBusy();
  return { owner, state: fromRow(row) };
}

function owned(userId: string, owner: string) {
  return and(eq(conversations.user_id, userId), eq(conversations.lock_owner, owner), sql`${conversations.lock_expires_at} > clock_timestamp()`);
}
export async function assertOwner(userId: string, owner: string): Promise<void> {
  const [row] = await db.select({ userId: conversations.user_id }).from(conversations).where(owned(userId, owner));
  if (!row) throw new LockLost();
}
export async function saveConversation(userId: string, owner: string, state: Conversation, executor: typeof db | Tx = db): Promise<void> {
  const [row] = await executor.update(conversations).set({
    messages: retainedMessages(state.messages, state.takenSequence), order_rules: state.rules, reply_language: state.language, options: state.options,
    known_facts: { chatId: state.chatId, chatStartSequence: state.chatStartSequence, nextSequence: state.nextSequence, takenSequence: state.takenSequence, lastCartChange: state.lastCartChange, speech: state.speech, dishes: state.dishes, latestOrder: state.latestOrder, nothingFound: state.nothingFound, searchFeedback: state.searchFeedback, pendingQuestion: state.pendingQuestion, lastPlacedOrderId: state.lastPlacedOrderId }, pending_confirmation: state.pending,
    clarify_streak: state.clarifyStreak, updated_at: sql`clock_timestamp()`,
  }).where(owned(userId, owner)).returning({ userId: conversations.user_id });
  if (!row) throw new LockLost();
}
export async function releaseConversation(userId: string, owner: string): Promise<void> {
  await db.update(conversations).set({ lock_owner: null, lock_expires_at: null })
    .where(and(eq(conversations.user_id, userId), eq(conversations.lock_owner, owner)));
}
export async function readConversation(userId: string): Promise<Conversation> {
  const [row] = await db.select().from(conversations).where(eq(conversations.user_id, userId));
  return row ? fromRow(row) : freshConversation();
}
export async function resetConversation(userId: string): Promise<void> {
  const { closeSession } = await import('./memory');
  await closeSession(userId, { reset: true });
}
export function clearOrderRules(state: Conversation): void {
  state.rules = { ...NO_RULES, diets: [], allergens: [] };
  state.options = []; state.pending = null; state.pendingQuestion = null;
}
