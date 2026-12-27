import { createHash } from 'node:crypto';
import { streamText, isStepCount, type LanguageModel, type ModelMessage } from 'ai';
import { AppError } from '@/core/errors';
import { errorFields, log } from '@/lib/log';
import { checkDish } from '@/core/guardrails';
import { usualOrders } from '@/core/orders';
import { reserveLimits, releaseLimits } from '@/core/rate-limit';
import { CartOut, OrderOut } from '@/core/schemas';
import type { Profile } from '@/core/types';
import type { Turn } from '@/lib/chat-client';
import { speechText } from '@/voice/speech-text';
import { basicMode, showSearchOptions } from './basic-mode';
import { confirmationGate } from './confirm-gate';
import { addMessage, assertOwner, ConversationBusy, LockLost, modelMessages, readTurnRules, releaseConversation, saveConversation, takeConversation, trimDishes } from './conversation';
import type { GenieEvent } from './events';
import { TurnTools, compactCart, compactOrder } from './local-tools';
import { openMcp } from './mcp-client';
import { createRouter, defaultCandidates } from './model-router';
import { allowedTools, buildPrompt, chooseSkill, detectLanguage } from './prompt';
import { answerQuestion } from './questions';
import { normaliseDigits, sanitiseMessage } from './sanitise';
import { smallTalk } from './small-talk';
import { clarify } from './clarify';
import { isConfirmation, isEmptyCartText, plainReply, readReplyText, replySentences } from './reply-text';
import { safeSearchFeedback } from './search-reply';
import { closeSessionLocked, compactMemory, emptyMemory, idleSession, memoryWorkPending, readMemory, shouldCloseSession, forgetMemory, forgetRequested, mayForget, rememberNameLocked } from './memory';

globalThis.AI_SDK_LOG_WARNINGS = false;

// Injectable by server-side callers only. HTTP bodies cannot choose a model or an origin.
export type TurnEnvironment = { origin: string; ip?: string; signal?: AbortSignal; model?: LanguageModel; onMemoryPending?: () => void };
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
      CONFIRMATION_INVALID: 'Ask for a new bill and confirm again.',
      ACKNOWLEDGEMENT_REQUIRED: 'Check the bill total and tap Confirm again.',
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
  let loggedError = false;
  const reportError = (error: unknown) => {
    if (loggedError) return;
    loggedError = true;
    log('warn', 'model.error', errorFields(error));
  };
  const emit = (event: GenieEvent) => { queue.push(event); wake?.(); wake = undefined; };
  const work = executeTurn(profile, input, { ...environment, origin: environment?.origin ?? process.env.APP_URL ?? 'http://127.0.0.1:3000', signal }, emit, reportError)
    .catch(error => { reportError(error); if (!signal.aborted) emit({ type: 'error', message: turnError(error) }); })
    .finally(() => { emit({ type: 'done' }); finished = true; });
  try {
    while (!finished || queue.length) {
      if (!queue.length) await new Promise<void>(resolve => { wake = resolve; });
      while (queue.length) yield queue.shift()!;
    }
  } finally { disconnect.abort(); await work; }
}

function dailyLimit(value: string | undefined, fallback: number): number {
  const limit = value && !/\D/.test(value) ? Number(value) : NaN;
  return Number.isSafeInteger(limit) && limit > 0 ? limit : fallback;
}

async function reserveAi(userId: string, ip: string) {
  const day = 86_400_000;
  const ipHash = createHash('sha256').update(ip).digest('hex');
  const reservations = await Promise.all([
    reserveLimits([`genie:user:${userId}`], dailyLimit(process.env.GENIE_DAILY_PER_USER, 40), day),
    reserveLimits([`genie:ip:${ipHash}`], dailyLimit(process.env.GENIE_DAILY_PER_IP, 80), day),
  ]);
  let released = false;
  const refund = async () => { if (!released) { released = true; await Promise.all(reservations.map(releaseLimits)); } };
  const allowed = !reservations.some(r => r.over);
  if (!allowed) await refund();
  return { allowed, refund };
}

async function executeTurn(profile: Profile, original: Turn, env: TurnEnvironment & { signal: AbortSignal }, send: (event: GenieEvent) => void, reportError: (error: unknown) => void) {
  const events: GenieEvent[] = [];
  const emit = (event: GenieEvent) => {
    if (event.type === 'text') {
      const previous = events.filter(e => e.type === 'text').at(-1);
      event = { ...event, text: (previous && previous.text.trim() ? ' ' : '') + event.text.trim() };
    }
    events.push(event); send(event);
  };
  const started = Date.now();
  const input = { ...original, text: sanitiseMessage(original.text ?? '') };
  const confirmationInput = { ...input };
  env.signal.throwIfAborted();
  const { state, owner } = await takeConversation(profile.userId);
  let tools: TurnTools | undefined;
  let mcp: Awaited<ReturnType<typeof openMcp>> | undefined;
  try {
    state.memory = await readMemory(profile.userId);
    if (idleSession(state)) await closeSessionLocked(profile.userId, owner, state, { idle: true });
    if (memoryWorkPending(state.memory)) env.onMemoryPending?.();
    const secret = state.pending?.preview.confirmation_id;
    if (secret) input.text = input.text.replaceAll(secret, '[confirmation]');
    for (const bill of [state.pending?.bill, input.bill]) {
      if (bill) input.text = input.text.replaceAll(bill, '[bill]');
    }
    const vegan = readTurnRules(state, input.text);
    state.language = detectLanguage(input.text, state.language);
    addMessage(state, { role: 'user', text: input.text || (input.choose_dish_id ? 'Choose the selected option.' : input.action === 'confirm' ? 'Confirm' : 'Reject') });
    await rememberNameLocked(profile.userId, input.text, { state, owner });
    const safetyForget = forgetRequested(input.text) && /\ballerg\w*\b|\b(?:diet|vegan|vegetarian|veg|nonveg|jain|eggetarian)\b|एलर्जी|आहार|शाकाहारी|खानपान/iu.test(input.text);
    if (forgetRequested(input.text) && !safetyForget) {
      const continuation = /(?:\s+(?:and|aur|और)\s+|[,;]\s*)(?=(?:show|find|search|order|add|give|recommend|suggest|dikhao|दिखा|खोजो|मंगवा)\b|दिखा|खोजो|मंगवा)/iu.exec(input.text);
      const request = continuation ? input.text.slice(0, continuation.index) : input.text;
      const all = /\b(?:all|everything|memories|memory)\b|सब|यादें|मेमोरी/iu.test(request);
      const items = state.memory.items.filter(item => mayForget(item, [request]));
      if (all) await forgetMemory(profile.userId, { all: true }, { state, owner });
      else for (const item of items) await forgetMemory(profile.userId, { id: item.id }, { state, owner });
      const what = items.map(item => item.kind === 'like' ? `that you like ${item.text}` : item.kind === 'dislike' ? `that you dislike ${item.text}` : item.kind === 'name' ? 'your name' : item.text).join(' and ');
      const deleted = all || items.length > 0;
      const reply = {
        english: deleted ? all ? "Done. I've forgotten everything saved about you." : `Done. I've forgotten ${what}.` : 'Nothing like that is saved.',
        hinglish: deleted ? 'Ho gaya. Maine woh saved memory mita di hai.' : 'Aisi koi memory saved nahi hai.',
        hindi: deleted ? 'हो गया। मैंने वह सहेजी हुई याद मिटा दी है।' : 'ऐसी कोई याद सहेजी हुई नहीं है।',
      }[state.language];
      emit({ type: 'text', text: reply }); addMessage(state, { role: 'assistant', text: reply });
      if (!continuation) return;
      input.text = input.text.slice(continuation.index + continuation[0].length).trim();
    }
    mcp = await openMcp(profile.userId, env.origin);
    const cart = CartOut.parse(await mcp.call('view_cart', {}));
    const latest = await mcp.call('track_order', {}).catch(error => {
      if (error instanceof AppError && error.code === 'NOT_FOUND') return null;
      throw error;
    });
    if (latest) state.latestOrder = OrderOut.parse(latest);
    const guard = () => assertOwner(profile.userId, owner);
    tools = new TurnTools({ profile, state, cart, mcp, emit, guard, text: input.text, owner });
    if (tools.explainProfileChange()) return;
    const checkedEmit = (event: GenieEvent) => {
      emit(event);
      if (event.type === 'text') { tools!.output = true; tools!.spoken = true; addMessage(state, { role: 'assistant', text: event.text }); }
    };
    if (vegan) tools.say(state.language === 'hindi' ? 'शाकाहारी विकल्पों में दूध और अंडा हटाऊँगा। शहद जैसी चीज़ों की जानकारी उपलब्ध नहीं है।' : state.language === 'hinglish' ? 'Veg mein dairy aur egg hataunga. Honey aur aisi cheezein check karne ki jaankari nahi hai.' : 'I’ll use veg dishes without dairy or egg. I don’t have the ingredient details to check honey and similar things.');
    const hadQuestion = !!state.pendingQuestion;
    if (await answerQuestion(tools, input)) return;
    if (await confirmationGate({ state, language: state.language, call: (name, args) => tools!.call(name, args), renew: () => tools!.preview(), emit: checkedEmit }, confirmationInput)) {
      if (tools.previewFresh && state.pending) tools.confirmationSpoken = true;
      if (!state.pending && state.latestOrder) await tools.call('view_cart', {});
      state.clarifyStreak = 0; return;
    }
    if (input.choose_dish_id) {
      const option = state.options.find(row => row.dish.id === input.choose_dish_id);
      if (!option) throw new AppError('INVALID_INPUT', 'That dish was not offered in this chat.', 'Choose one of the shown options.');
      await tools.call('add_to_cart', { dish_id: option.dish.id });
      if (tools.ended) return;
      await tools.preview(); tools.confirm(); state.clarifyStreak = 0; return;
    }
    if (smallTalk(tools, input.text)) return;
    if (await clarify(tools, input.text, hadQuestion)) return;
    env.signal.throwIfAborted();
    const quota = await reserveAi(profile.userId, env.ip ?? 'unknown');
    if (!quota.allowed) {
      emit({ type: 'mode', mode: 'basic', model: null });
      await basicMode(tools, input.text);
    } else {
      try {
        const model = env.model ?? defaultModel();
        const usage = await modelTurn(profile, tools, model, env.signal, Math.max(1, 45_000 - (Date.now() - started)));
        emit({ type: 'mode', mode: 'ai', model: typeof model === 'string' ? model : 'lastUsed' in model && typeof model.lastUsed === 'function' ? model.lastUsed() : model.modelId, ...(usage ? { usage } : {}) });
      } catch (error) {
        reportError(error);
        await tools.settled();
        if (!tools.modelOutput) await quota.refund();
        if (tools.mutationAttempted) {
          // A failed model or lost write response can never justify repeating an add.
          await tools.call('view_cart', {}); tools.cartChanged = true;
        } else if (!env.signal.aborted && !tools.ended) {
          emit({ type: 'mode', mode: 'basic', model: null });
          // Once useful text is visible, a timeout gets a short ending instead of a second answer.
          if (!tools.modelOutput || (error instanceof Error && error.name === 'AllModelsBusy')) await basicMode(tools, input.text);
          else if (!tools.lastAlternatives.length) await tools.finishReply();
        }
      }
    }
  } finally {
    try {
      if (tools) {
        await tools.settled();
        // This also runs after browser cancellation; reload must recover a changed cart’s preview.
        if (tools.cartChanged && !tools.previewFresh && tools.cart.items.length && !state.pendingQuestion) await tools.preview().catch(error => { reportError(error); emit({ type: 'error', message: turnError(error) }); });
        if (!env.signal.aborted && tools.lastAlternatives.length && !tools.ended && !tools.cartChanged && !state.pending) await showSearchOptions(tools, []);
        if (!env.signal.aborted) {
          await tools.finishReply();
          if (tools.previewFresh) tools.confirm();
        }
        trimDishes(state, tools.cart);
        state.clarifyStreak = tools.asked ? 1 : 0;
      }
      state.speech = speechText(events, state.language);
      if (shouldCloseSession(state)) {
        if (await closeSessionLocked(profile.userId, owner, state, { rolling: true })) env.onMemoryPending?.();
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
    last_search: safeSearchFeedback(tools.state.searchFeedback, profile.city),
    latest_order: tools.state.latestOrder ? compactOrder(tools.state.latestOrder) : null,
    ...compactMemory(tools.state.memory ?? emptyMemory(), modelMessages(tools.state), tools.settings.text),
    last_cart_change: tools.state.lastCartChange,
    usual_orders: usual.map(({ dish, restaurant, times }) => ({ id: dish.id, name: dish.name, price: dish.price, restaurant: restaurant.name, times })),
  };
  return [
    ...modelMessages(tools.state),
    { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'current-state', toolName: 'view_cart', input: {} }] },
    { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'current-state', toolName: 'view_cart', output: { type: 'json', value: data } }] },
  ];
}

async function modelTurn(profile: Profile, tools: TurnTools, model: LanguageModel, disconnect: AbortSignal, remaining: number) {
  const timeout = AbortSignal.timeout(remaining);
  const signal = AbortSignal.any([disconnect, timeout]);
  const skill = chooseSkill({ optionsShown: tools.state.options.length > 0, cartItems: tools.cart.items.length, activeOrder: !!tools.state.latestOrder && !['DELIVERED', 'CANCELLED'].includes(tools.state.latestOrder.status) });
  const names = tools.recallQuestion ? [] : allowedTools(skill, { askedLastTurn: tools.state.clarifyStreak > 0 });
  const offered = tools.modelTools(names, signal);
  const messages = await contextMessages(profile, tools);
  const system = () => buildPrompt(skill, { profile, cart: null, replyLanguage: tools.state.language, rules: tools.state.rules, nothingFound: tools.nothingFound });
  const result = streamText({
    model, tools: offered, messages,
    // Commerce/tool data travels exclusively in tool messages, never in the system instructions.
    system: system(),
    maxOutputTokens: 500, maxRetries: 0, temperature: 0.4, abortSignal: signal,
    stopWhen: [isStepCount(8), () => tools.ended],
    prepareStep: () => ({ system: system(), activeTools: Object.keys(offered).filter(name => !(name === 'search_restaurants' && tools.searchFailures >= 2)) }),
    onError: () => {},
  });
  let buffer = '';
  let structured = false;
  let blockedQuestion = false;
  const proseBlocks: string[] = [];
  const sentence = async (text: string, block: string) => {
    if (tools.ended || !/[\p{L}\p{N}]/u.test(text)) return;
    tools.modelOutput = true;
    text = tools.checked(text, '', block);
    if (!text) return;
    if (!tools.cart.items.length && isEmptyCartText(text)) return;
    if (isConfirmation(text)) {
      if (!tools.cart.items.length) { if (!tools.spoken && !tools.lastAlternatives.length) tools.say(tools.lines.empty); return; }
      if (!tools.state.pending) await tools.preview();
      return;
    }
    if (/[?？]$/u.test(text) && !tools.state.pending) {
      if (tools.lastAlternatives.length) return;
      if (tools.state.clarifyStreak) { blockedQuestion = true; return; }
      tools.askUser({ question: text, choices: [] }); return;
    }
    tools.say(text, block);
  };
  const prose = async (text: string) => {
    for (const part of replySentences(text)) await sentence(/[.!?।]$/u.test(part) ? part : `${part}.`, text);
  };
  const flush = async () => {
    structured = await readReplyText(buffer, async text => { if (text.trim()) proseBlocks.push(normaliseDigits(text)); }, (name, input) => tools.recoverDisplay(name, input, signal)) || structured;
    buffer = '';
  };
  for await (const part of result.fullStream) {
    if (part.type === 'error') throw part.error;
    if (part.type === 'text-delta' && !tools.ended) { tools.modelOutput = true; buffer += part.text; }
    if (part.type === 'text-end') await flush();
  }
  signal.throwIfAborted();
  if (buffer && !tools.ended) await flush();
  const safeBlocks = proseBlocks.filter(block => !tools.rejectBlock(block));
  const text = safeBlocks.join(' ');
  if (!tools.ended) await tools.recoverUnavailable(text);
  if (!tools.recallQuestion && !tools.ended && !tools.itemsChanged && !tools.asked) {
    const spoken = plainReply(text);
    const nameIndex = (name: string) => new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{M}\\p{N}])`, 'iu').exec(spoken)?.index ?? -1;
    const candidates = tools.turnDishes.map(row => {
      const base = row.dish.name.replace(/\s*\([^)]*\)$/u, '');
      const full = nameIndex(row.dish.name);
      const index = full >= 0 ? full : nameIndex(base);
      const price = /^\s*(?:(?:is|costs?|for|at)\s+)?(?:₹\s*([\d,]+)|([\d,]+)\s*₹)/iu.exec(spoken.slice(index + base.length));
      return { row, base, full: full >= 0, index, price: Number((price?.[1] ?? price?.[2])?.replaceAll(',', '')) };
    }).filter(pick => pick.index >= 0);
    const named = candidates.filter(pick => {
      if (pick.full) return true;
      const variants = candidates.filter(other => other.base === pick.base);
      if (variants.some(other => other.full)) return false;
      return pick === (variants.find(other => other.row.dish.price === pick.price) ?? variants[0]);
    }).sort((a, b) => a.index - b.index).slice(0, 3);
    const sentence = named.length === 1 && text.length <= 500 && replySentences(text).length === 1
      && !/[\n:]|\*\*|^\s*[-*+•]|\s[–—]\s/u.test(text) ? tools.checked(spoken, '', text) : '';
    if (named.length) await tools.showOptions({
      message: sentence || { english: 'Choose one of these options.', hinglish: 'Inmein se ek chunein.', hindi: 'इनमें से एक चुनें।' }[tools.state.language],
      options: named.map(({ row }) => ({ dish_id: row.dish.id, reason: tools.lines.reason })),
    });
  }
  await tools.showRequestedOptions();
  if (!tools.ended) for (const block of safeBlocks) await prose(block);
  if (tools.lastAlternatives.length && !tools.ended && !tools.cartChanged && !tools.state.pending) await showSearchOptions(tools, []);
  if (structured && !tools.ended && !tools.cartChanged && !tools.state.pending) {
    if (tools.turnDishes.length) await showSearchOptions(tools, tools.turnDishes);
    else await basicMode(tools, '');
  }
  if (blockedQuestion && !tools.ended && !tools.state.pending) await basicMode(tools, '');
  const [usage, steps] = await Promise.all([result.usage, result.steps]);
  if (usage.inputTokens === undefined && usage.outputTokens === undefined) return;
  return {
    ...(usage.inputTokens === undefined ? {} : { input_tokens: usage.inputTokens }),
    ...(usage.outputTokens === undefined ? {} : { output_tokens: usage.outputTokens }),
    steps: steps.length,
  };
}
