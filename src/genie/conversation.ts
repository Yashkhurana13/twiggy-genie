import { randomUUID } from 'node:crypto';
import { and, eq, isNull, lte, or, sql } from 'drizzle-orm';
import type { ModelMessage } from 'ai';
import { db } from '@/db/client';
import { conversations } from '@/db/schema';
import { mergeRules, type OrderRulesInput } from '@/core/guardrails';
import type { CartOut, DishOut, OrderOut, PreviewOut, RestaurantOut } from '@/core/schemas';
import { NO_RULES, type OrderRules } from '@/core/types';
import { readLimits } from './limits';
import type { ReplyLanguage } from './prompt';

export type SavedDish = { dish: DishOut; restaurant: RestaurantOut; eta_minutes: number };
export type Option = SavedDish & { reason: string };
export type RecentMessage = { role: 'user' | 'assistant' | 'tool'; text: string; name?: string };
export type Pending = { preview: PreviewOut; stage: 'first' | 'second' };
export type Conversation = {
  messages: RecentMessage[]; rules: OrderRules; language: ReplyLanguage; options: Option[];
  dishes: SavedDish[]; latestOrder: OrderOut | null; clarifyStreak: number; pending: Pending | null;
};
export type VisibleConversation = {
  messages: RecentMessage[]; options: Option[]; preview: Pending | null; cart: CartOut; order: OrderOut | null;
};

export function freshConversation(): Conversation {
  return { messages: [], rules: { diets: [], allergens: [], maxTotal: null }, language: 'english', options: [], dishes: [], latestOrder: null, clarifyStreak: 0, pending: null };
}

export function readTurnRules(state: Conversation, text: string): boolean {
  const input = readLimits(text);
  const vegan = /\bvegan\b|वीगन/u.test(text.toLowerCase()) && !/\b(?:not|no)\s+vegan\b/i.test(text);
  state.rules = mergeRules(state.rules, input);
  if (vegan) state.rules = mergeRules(state.rules, { diet: 'veg', exclude_allergens: ['dairy', 'egg'] });
  return vegan;
}

/** Model limits accumulate; only a new user message may raise a saved budget. */
export function mergeToolRules(state: Conversation, input: OrderRulesInput): OrderRulesInput {
  const cap = input.max_total;
  const old = state.rules.maxTotal;
  state.rules = mergeRules(state.rules, { ...input, max_total: cap === undefined ? undefined : old === null ? cap : Math.min(old, cap) });
  const { diets, allergens, maxTotal } = state.rules;
  const diet = diets.includes('veg') ? 'veg' : diets.includes('jain') ? 'jain' : diets.includes('eggetarian') ? 'eggetarian' : diets[0];
  return { ...(diet ? { diet } : {}), ...(allergens.length ? { exclude_allergens: allergens } : {}), ...(maxTotal !== null ? { max_total: maxTotal } : {}) };
}

export function addMessage(state: Conversation, message: RecentMessage): void {
  state.messages = [...state.messages, { ...message, text: message.text.slice(0, message.role === 'tool' ? 240 : 2000) }].slice(-12);
}

export function modelMessages(state: Conversation): ModelMessage[] {
  return state.messages.flatMap((message, index): ModelMessage[] => {
    if (message.role !== 'tool') return [{ role: message.role, content: message.text }];
    const toolCallId = `history-${index}`;
    const toolName = message.name ?? 'view_cart';
    return [
      { role: 'assistant', content: [{ type: 'tool-call', toolCallId, toolName, input: {} }] },
      { role: 'tool', content: [{ type: 'tool-result', toolCallId, toolName, output: { type: 'text', value: message.text } }] },
    ];
  });
}

export function visibleConversation(state: Conversation, cart: CartOut): VisibleConversation {
  return { messages: state.messages.filter((message) => message.role !== 'tool'), options: state.options, preview: state.pending, cart, order: state.latestOrder };
}

function fromRow(row: typeof conversations.$inferSelect): Conversation {
  const facts = row.known_facts as { dishes?: SavedDish[]; latestOrder?: OrderOut | null };
  return {
    messages: row.messages as RecentMessage[], rules: row.order_rules, language: row.reply_language as ReplyLanguage,
    options: row.options as Option[], dishes: facts.dishes ?? [], latestOrder: facts.latestOrder ?? null,
    clarifyStreak: row.clarify_streak, pending: row.pending_confirmation as Pending | null,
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
export async function saveConversation(userId: string, owner: string, state: Conversation): Promise<void> {
  const [row] = await db.update(conversations).set({
    messages: state.messages.slice(-12), order_rules: state.rules, reply_language: state.language, options: state.options,
    known_facts: { dishes: state.dishes, latestOrder: state.latestOrder }, pending_confirmation: state.pending,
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
  const { owner } = await takeConversation(userId);
  try { await saveConversation(userId, owner, freshConversation()); }
  finally { await releaseConversation(userId, owner); }
}
export function clearOrderRules(state: Conversation): void {
  state.rules = { ...NO_RULES, diets: [], allergens: [] };
  state.options = []; state.pending = null;
}
