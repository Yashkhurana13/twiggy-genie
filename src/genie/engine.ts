import { createHash } from 'node:crypto';
import { streamText, isStepCount, type LanguageModel, type ModelMessage } from 'ai';
import { AppError } from '@/core/errors';
import { checkDish } from '@/core/guardrails';
import { usualOrders } from '@/core/orders';
import { reserveLimits, releaseLimits } from '@/core/rate-limit';
import { CartOut, OrderOut } from '@/core/schemas';
import type { Profile } from '@/core/types';
import type { Turn } from '@/lib/chat-client';
import { basicMode } from './basic-mode';
import { confirmationGate } from './confirm-gate';
import { addMessage, assertOwner, ConversationBusy, LockLost, modelMessages, readTurnRules, releaseConversation, saveConversation, takeConversation } from './conversation';
import type { GenieEvent } from './events';
import { TurnTools, compactCart, compactOrder } from './local-tools';
import { openMcp } from './mcp-client';
import { createRouter, defaultCandidates } from './model-router';
import { allowedTools, buildPrompt, chooseSkill, detectLanguage } from './prompt';
import { sanitiseMessage } from './sanitise';

// Injectable by server-side callers only. HTTP bodies cannot choose a model or an origin.
export type TurnEnvironment = { origin: string; ip?: string; signal?: AbortSignal; model?: LanguageModel };
let router: ReturnType<typeof createRouter> | undefined;
function defaultModel() { return router ??= createRouter(defaultCandidates(process.env)); }

export function turnError(error: unknown): string {
  if (error instanceof ConversationBusy) return error.message;
  if (error instanceof LockLost) return 'This reply took too long. Reload the chat and try again.';
  if (error instanceof AppError) {
    const next: Partial<Record<AppError['code'], string>> = {
      CART_HAS_OTHER_RESTAURANT: 'Tell me whether to replace those items.',
      OVER_MAX_TOTAL: 'Remove an item or tell me a new budget.',
      CART_ITEMS_CONFLICT: 'Remove the named items before continuing.',
      CONFIRMATION_INVALID: 'Ask for a fresh preview and confirm again.',
      ACKNOWLEDGEMENT_REQUIRED: 'Check the preview total and tap Confirm again.',
    };
    return `${error.message} ${next[error.code] ?? error.nextStep}`.replace(/\s+/g, ' ').trim();
  }
  return 'I couldn’t finish that reply. Check your cart and try again.';
}

/** Drain commerce work on cancellation, then save state and release only this turn’s lock. */
export async function* runTurn(profile: Profile, input: Turn, environment?: TurnEnvironment): AsyncGenerator<GenieEvent> {
  const disconnect = new AbortController();
  const signal = environment?.signal ? AbortSignal.any([environment.signal, disconnect.signal]) : disconnect.signal;
  const queue: GenieEvent[] = [];
  let wake: (() => void) | undefined;
  let finished = false;
  const emit = (event: GenieEvent) => { queue.push(event); wake?.(); wake = undefined; };
  const work = executeTurn(profile, input, { ...environment, origin: environment?.origin ?? process.env.APP_URL ?? 'http://127.0.0.1:3000', signal }, emit)
    .catch(error => { if (!signal.aborted) emit({ type: 'error', message: turnError(error) }); })
    .finally(() => { emit({ type: 'done' }); finished = true; });
  try {
    while (!finished || queue.length) {
      if (!queue.length) await new Promise<void>(resolve => { wake = resolve; });
      while (queue.length) yield queue.shift()!;
    }
  } finally { disconnect.abort(); await work; }
}

async function reserveAi(userId: string, ip: string) {
  const day = 86_400_000;
  const ipHash = createHash('sha256').update(ip).digest('hex');
  const reservations = await Promise.all([
    reserveLimits([`genie:user:${userId}`], 40, day), reserveLimits([`genie:ip:${ipHash}`], 80, day),
  ]);
  let released = false;
  const refund = async () => { if (!released) { released = true; await Promise.all(reservations.map(releaseLimits)); } };
  const allowed = !reservations.some(r => r.over);
  if (!allowed) await refund();
  return { allowed, refund };
}

async function executeTurn(profile: Profile, original: Turn, env: TurnEnvironment & { signal: AbortSignal }, emit: (event: GenieEvent) => void) {
  const started = Date.now();
  const input = { ...original, text: sanitiseMessage(original.text ?? '') };
  env.signal.throwIfAborted();
  const { state, owner } = await takeConversation(profile.userId);
  let tools: TurnTools | undefined;
  let mcp: Awaited<ReturnType<typeof openMcp>> | undefined;
  try {
    const secret = state.pending?.preview.confirmation_id;
    if (secret) input.text = input.text.replaceAll(secret, '[confirmation]');
    const vegan = readTurnRules(state, input.text);
    state.language = detectLanguage(input.text, state.language);
    addMessage(state, { role: 'user', text: input.text || (input.choose_dish_id ? 'Choose the selected option.' : input.action === 'confirm' ? 'Confirm' : 'Reject') });
    mcp = await openMcp(profile.userId, env.origin);
    const cart = CartOut.parse(await mcp.call('view_cart', {}));
    const latest = await mcp.call('track_order', {}).catch(error => {
      if (error instanceof AppError && error.code === 'NOT_FOUND') return null;
      throw error;
    });
    if (latest) state.latestOrder = OrderOut.parse(latest);
    const guard = () => assertOwner(profile.userId, owner);
    tools = new TurnTools({ profile, state, cart, mcp, emit, guard, text: input.text });
    const checkedEmit = (event: GenieEvent) => {
      emit(event);
      if (event.type === 'text') { tools!.output = true; addMessage(state, { role: 'assistant', text: event.text }); }
    };
    if (vegan) tools.say(state.language === 'hindi' ? 'शाकाहारी विकल्पों में दूध और अंडा हटाऊँगा। शहद जैसी चीज़ों की जानकारी उपलब्ध नहीं है।' : state.language === 'hinglish' ? 'Veg mein dairy aur egg hataunga. Honey aur aisi cheezein catalogue mein check nahi ho sakti.' : 'I’ll use veg dishes without dairy or egg. Honey and similar ingredients can’t be checked in this catalogue.');
    if (await confirmationGate({ state, language: state.language, call: (name, args) => tools!.call(name, args), renew: () => tools!.preview(), emit: checkedEmit }, input)) {
      if (!state.pending && state.latestOrder) await tools.call('view_cart', {});
      state.clarifyStreak = 0; return;
    }
    if (input.choose_dish_id) {
      const option = state.options.find(row => row.dish.id === input.choose_dish_id);
      if (!option) throw new AppError('INVALID_INPUT', 'That dish was not offered in this chat.', 'Choose one of the shown options.');
      await tools.call('add_to_cart', { dish_id: option.dish.id, quantity: 1 });
      await tools.preview(); tools.say(tools.lines.confirm); state.clarifyStreak = 0; return;
    }
    env.signal.throwIfAborted();
    const quota = await reserveAi(profile.userId, env.ip ?? 'unknown');
    if (!quota.allowed) {
      emit({ type: 'mode', mode: 'basic', model: null });
      await basicMode(tools, input.text);
    } else {
      try {
        const model = env.model ?? defaultModel();
        await modelTurn(profile, tools, model, env.signal, Math.max(1, 45_000 - (Date.now() - started)));
        emit({ type: 'mode', mode: 'ai', model: typeof model === 'string' ? model : 'lastUsed' in model && typeof model.lastUsed === 'function' ? model.lastUsed() : model.modelId });
      } catch (error) {
        await tools.settled();
        if (!tools.modelOutput) await quota.refund();
        if (tools.mutationAttempted) {
          // A failed model or lost write response can never justify repeating an add.
          await tools.call('view_cart', {}); tools.cartChanged = true;
        } else if (!env.signal.aborted && !tools.ended) {
          emit({ type: 'mode', mode: 'basic', model: null });
          // Once useful text is visible, a timeout gets a short ending instead of a second answer.
          if (!tools.modelOutput || (error instanceof Error && error.name === 'AllModelsBusy')) await basicMode(tools, input.text);
          else tools.say(tools.factualLine());
        }
      }
    }
  } finally {
    try {
      if (tools) {
        await tools.settled();
        // This also runs after browser cancellation; reload must recover a changed cart’s preview.
        if (tools.cartChanged && !tools.previewFresh && tools.cart.items.length) await tools.preview().catch(error => emit({ type: 'error', message: turnError(error) }));
        if (!tools.output && !env.signal.aborted) tools.say(tools.factualLine());
        state.clarifyStreak = tools.asked ? 1 : 0;
      }
      await saveConversation(profile.userId, owner, state);
    } finally {
      try { await mcp?.close(); }
      finally { await releaseConversation(profile.userId, owner); }
    }
  }
}

async function contextMessages(profile: Profile, tools: TurnTools): Promise<ModelMessage[]> {
  const usual = (await usualOrders(profile)).filter(row => checkDish(profile, tools.state.rules, row.dish, row.restaurant).length === 0).slice(0, 3);
  tools.additionalFacts = usual;
  const data = {
    cart: compactCart(tools.cart), options: tools.state.options.map(({ dish, restaurant, eta_minutes }) => ({ id: dish.id, name: dish.name, price: dish.price, spice: dish.spice_level, rating: dish.rating, eta: eta_minutes, restaurant: { id: restaurant.id, name: restaurant.name } })),
    latest_order: tools.state.latestOrder ? compactOrder(tools.state.latestOrder) : null,
    usual_orders: usual.map(({ dish, restaurant, times }) => ({ id: dish.id, name: dish.name, price: dish.price, restaurant: restaurant.name, times })),
  };
  return [
    { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'current-state', toolName: 'view_cart', input: {} }] },
    { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'current-state', toolName: 'view_cart', output: { type: 'json', value: data } }] },
    ...modelMessages(tools.state),
  ];
}

async function modelTurn(profile: Profile, tools: TurnTools, model: LanguageModel, disconnect: AbortSignal, remaining: number) {
  const timeout = AbortSignal.timeout(remaining);
  const signal = AbortSignal.any([disconnect, timeout]);
  const skill = chooseSkill({ optionsShown: tools.state.options.length > 0, cartItems: tools.cart.items.length, activeOrder: !!tools.state.latestOrder && !['DELIVERED', 'CANCELLED'].includes(tools.state.latestOrder.status) });
  const names = allowedTools(skill, { askedLastTurn: tools.state.clarifyStreak > 0 });
  const offered = tools.modelTools(names, signal);
  const messages = await contextMessages(profile, tools);
  const result = streamText({
    model, tools: offered, messages,
    // Commerce/tool data travels exclusively in tool messages, never in the system instructions.
    system: buildPrompt(skill, { profile, cart: null, replyLanguage: tools.state.language, rules: tools.state.rules }),
    maxOutputTokens: 500, maxRetries: 0, temperature: 0.4, abortSignal: signal,
    stopWhen: [isStepCount(8), () => tools.ended],
    prepareStep: () => ({ activeTools: Object.keys(offered).filter(name => !(name === 'search_restaurants' && tools.searchFailures >= 2)) }),
    onError: () => {},
  });
  let buffer = '';
  let blockedQuestion = false;
  const sentence = async (text: string) => {
    if (tools.ended) return;
    tools.modelOutput = true;
    if ((/\bconfirm\b|\bshall (?:i|we)\b|पुष्टि|कन्फर्म/u.test(text.toLowerCase()) || (/[?？]$/u.test(text) && /\b(order|checkout|proceed|go ahead|kar du|kar doon)\b|कर दू[ँं]/iu.test(text))) && !tools.state.pending) {
      if (!tools.cart.items.length) { tools.say(tools.lines.empty); return; }
      await tools.preview();
    }
    if (/[?？]$/u.test(text) && !tools.state.pending) {
      if (tools.state.clarifyStreak) { blockedQuestion = true; return; }
      tools.askUser({ question: text, choices: [] }); return;
    }
    tools.say(text);
  };
  for await (const part of result.fullStream) {
    if (part.type === 'error') throw part.error;
    if (part.type === 'text-delta' && !tools.ended) {
      buffer += part.text;
      let match: RegExpExecArray | null;
      while ((match = /^([\s\S]*?[.!?।])(?=\s)/u.exec(buffer))) {
        await sentence(match[1].trim()); buffer = buffer.slice(match[0].length).trimStart();
      }
    }
  }
  signal.throwIfAborted();
  if (buffer.trim() && !tools.ended) await sentence(/[.!?।]$/u.test(buffer.trim()) ? buffer.trim() : `${buffer.trim()}.`);
  if (blockedQuestion && !tools.ended && !tools.state.pending) await basicMode(tools, '');
}
