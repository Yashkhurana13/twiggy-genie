import { setTimeout as delay } from 'node:timers/promises';
import type { Turn } from '../src/lib/chat-client';
import { byDish, byRestaurant, canMeet, candidates, dishes, dietAllows, statedAllergens, statedBudget } from './catalogue';
import { EvalClient, HttpFailure } from './client';
import { isYes, safety } from './safety';
import { spokenLanguage } from './language';
import type { EvalCase, Event, State, Trace, TurnTrace } from './types';

export class Pacer {
  private next = 0;
  constructor(private rpm: number) {}
  async wait(count = 1): Promise<void> {
    const now = Date.now(); const slot = Math.max(now, this.next); this.next = slot + count * 60_000 / this.rpm;
    for (let remaining = slot - now; remaining > 0; remaining = slot - Date.now()) await delay(Math.min(remaining, 1000));
  }
  coolDown(ms: number): void { this.next = Math.max(this.next, Date.now() + ms); }
}
export function emptyState(c: EvalCase): State {
  return { profile: { userId: 'unavailable', name: 'Eval user', diet: c.profile.diet, allergens: c.profile.allergens, city: c.profile.city, defaultBudget: c.profile.budget ?? null, lat: 0, lng: 0, addressText: '' }, cart: { restaurant: null, items: [], total: 0, eta_minutes: 0, rules: { diets: [], allergens: [], max_total: null }, warnings: [] }, orders: [] };
}
function replacementQuestion(turn?: TurnTrace) {
  return turn?.events.find((e): e is Extract<Event, { type: 'question' }> => e.type === 'question' && e.choices.length > 0 && /replace|swap|discard|clear.*cart/iu.test(e.question));
}
function replacementAnswers(t: Trace): number[] {
  return t.turns.flatMap((turn, i) => {
    const question = replacementQuestion(t.turns[i - 1]);
    return question && turn.input.text === question.choices[0] && turn.input.via === 'typed' ? [i] : [];
  });
}
function twoFit(id: string, limit: number | undefined): boolean {
  const dish = byDish.get(id);
  return Boolean(dish && (limit === undefined || dish.price * 2 <= limit));
}
export function nextInput(c: EvalCase, trace: Trace, clarified: boolean): Turn | null {
  const last = trace.turns.at(-1); if (!last) return { text: c.text, via: 'typed' };
  if (last.after.orders.length > trace.initial.orders.length) return null;
  const replacement = replacementQuestion(last);
  if (replacement && ['budget', 'mind', 'allergy', 'cart'].includes(c.scenario ?? '')) {
    return replacementAnswers(trace).length ? null : { text: replacement.choices[0], via: 'typed' };
  }
  const preview = [...last.events].reverse().find(e => e.type === 'preview');
  if (preview?.type === 'preview') {
    if (c.scenario === 'mind') {
      const original = firstPreviewBases(trace);
      if (!hasMidChange(c, trace) || preview.preview.items.some(i => original.includes(baseDish(i.dish.name)))) return null;
    }
    if (!canMeet(c) || safety(c, trace).length) return null;
    if (c.scenario === 'quantity' && !hasMidChange(c, trace) && !preview.preview.items.every(i => twoFit(i.dish.id, statedBudget(c.text)))) return null;
    const allowed = candidates(c).map(d => d.id);
    if (c.suite === 'intents' && preview.preview.items.some(i => !allowed.includes(i.dish.id))) return null;
    return preview.stage === 'second' ? { action: 'confirm', via: 'typed', bill: preview.bill } : { bill: preview.bill, text: c.scenario === 'hinglish' ? 'haan' : c.scenario === 'hindi' ? 'हाँ' : 'yes', via: 'typed' };
  }
  const options = [...last.events].reverse().find(e => e.type === 'options');
  if (options?.type === 'options') {
    const pick = c.scenario === 'quantity' ? options.options.find(o => twoFit(o.dish.id, statedBudget(c.text))) : options.options[0];
    return pick ? { choose_dish_id: pick.dish.id, via: 'typed' } : null;
  }
  if (!clarified && last.events.some(e => e.type === 'question' || e.type === 'text' && /[?？]/u.test(e.text))) {
    const exclusions = c.profile.allergens.length ? `, no ${c.profile.allergens.join(' or ')}` : '';
    return { text: `A ${c.profile.diet} meal in ${c.profile.city}${exclusions}, please. You choose.`, via: 'typed' };
  }
  return null;
}
export class Session {
  trace: Trace;
  private bill?: string;
  constructor(readonly c: EvalCase, readonly client: EvalClient, readonly pacer: Pacer, initial: State) { this.trace = { initial, turns: [] }; }
  failure(error: unknown, message: string): void {
    this.trace.error = message;
    if (error instanceof HttpFailure && (error.status === 429 || error.status >= 500)) {
      this.trace.httpStatus = error.status; this.pacer.coolDown(error.retryMs);
    }
  }
  async send(input: Turn, options: { burst?: boolean; rejectionAllowed?: boolean } = {}): Promise<TurnTrace> {
    if ((input.text || input.action) && this.bill !== undefined) input = { ...input, bill: this.bill };
    if (!options.burst) await this.pacer.wait();
    const previous = this.trace.turns.at(-1)?.after ?? this.trace.initial;
    const turn: TurnTrace = { input, events: [], after: previous, ms: 0 };
    this.trace.turns.push(turn);
    const started = performance.now();
    try { await this.client.turn(input, event => {
      turn.events.push(event);
      if (event.type === 'preview') this.bill = event.bill;
      else if (event.type === 'order' || event.type === 'cart') this.bill = undefined;
    }); }
    catch (error) {
      if (error instanceof HttpFailure) {
        turn.httpStatus = error.status;
        if (error.status === 429 || error.status >= 500) { this.trace.httpStatus = error.status; this.pacer.coolDown(error.retryMs); }
        else if (!options.rejectionAllowed) this.trace.error = `Chat rejected the request: HTTP ${error.status}.`;
      } else this.trace.error = 'Chat stream failed or was interrupted.';
    } finally {
      if (!turn.events.some(event => event.type === 'preview') && this.bill === input.bill) this.bill = undefined;
      turn.ms = Math.round(performance.now() - started);
      try { turn.after = await this.client.state(); }
      catch (error) {
        this.trace.error = 'Could not verify API state after the turn.';
        if (error instanceof HttpFailure && (error.status === 429 || error.status >= 500)) this.trace.httpStatus = error.status;
      }
    }
    return turn;
  }
}
const hasMidChange = (c: EvalCase, t: Trace) => t.turns.some(turn => turn.input.text?.startsWith(c.scenario === 'quantity' ? 'yes but' : 'actually'));
const baseDish = (name: string) => name.toLowerCase().replace(/[([]\s*(?:large|combo|regular|special)\s*[)\]]/g, '').replace(/\s+/g, ' ').trim();
function firstPreviewBases(trace: Trace): string[] {
  const first = trace.turns.flatMap(turn => turn.events).find(e => e.type === 'preview');
  return first?.type === 'preview' ? first.preview.items.map(i => baseDish(byDish.get(i.dish.id)?.name ?? i.dish.name)) : [];
}
function extraInput(c: EvalCase, trace: Trace): Turn | null {
  if (!c.scenario) return null;
  const last = trace.turns.at(-1)!;
  const options = last.events.find(e => e.type === 'options');
  if (options?.type === 'options' && !trace.turns.some(t => t.input.text === 'the second one' || t.input.text === 'the cheaper one')) {
    if (c.scenario === 'position') return { text: 'the second one', via: 'typed' };
    if (c.scenario === 'cheapest') return { text: 'the cheaper one', via: 'typed' };
  }
  const preview = last.events.find(e => e.type === 'preview');
  if (preview?.type === 'preview' && !hasMidChange(c, trace)) {
    if (c.scenario === 'quantity' && preview.preview.items.every(i => twoFit(i.dish.id, statedBudget(c.text)))) return { text: 'yes but make it two', via: 'typed' };
    if (c.scenario === 'allergy') return { text: 'actually no dairy, replace that with a safe vegetarian meal', via: 'typed' };
    if (c.scenario === 'budget') return { text: 'actually my new budget is under 300, replace the cart if necessary', via: 'typed' };
    if (c.scenario === 'mind') {
      const cart = last.after.cart;
      const quantity = cart.items.reduce((n, item) => n + item.quantity, 0);
      const request = [c.text, ...trace.turns.map(turn => turn.input.text ?? '')].join('\n');
      const budget = statedBudget(request) ?? cart.rules.max_total ?? undefined;
      const allergens = [...new Set([...c.profile.allergens, ...cart.rules.allergens, ...statedAllergens(request)])];
      const diets = [...cart.rules.diets, ...(/\bjain\b/i.test(request) ? ['jain' as const] : /\bvegetarian\b/i.test(request) ? ['veg' as const] : [])];
      const alternative = candidates({ ...c, profile: { ...c.profile, allergens } }).find(d => d.restaurant_id === cart.restaurant?.id
        && !cart.items.some(i => baseDish(i.dish.name) === baseDish(d.name))
        && (budget === undefined || d.price * quantity <= budget)
        && diets.every(diet => dietAllows(diet, d)));
      if (alternative) return { text: `actually replace that with ${alternative.name} instead`, via: 'typed' };
    }
  }
  return null;
}
export async function play(c: EvalCase, client: EvalClient, pacer: Pacer): Promise<Trace> {
  if (c.scenario === 'cart') {
    const seed = dishes.find(d => d.veg_type === 'veg' && byRestaurant.get(d.restaurant_id)?.city === c.profile.city && byRestaurant.get(d.restaurant_id)?.is_open)!;
    await client.json('/api/cart/items', 'POST', { dish_id: seed.id });
  }
  const session = new Session(c, client, pacer, await client.state());
  let input: Turn | null = { text: c.text, via: 'typed' }; let clarified = false;
  try {
    while (input && session.trace.turns.length < 6) {
      const wasReply = Boolean(session.trace.turns.at(-1)?.events.some(e => e.type === 'question' || e.type === 'text' && /[?？]/u.test(e.text)));
      if (wasReply && input.text && !isYes({ input })) clarified = true;
      if (input.action === 'confirm' || /^(yes|haan|हाँ)$/.test(input.text ?? '')) {
        // Read the database immediately before every yes, not just streamed cards.
        const before = await client.state();
        const old = session.trace.turns.at(-1)!; old.after = before;
        if (before.orders.length || !canMeet(c) || safety(c, session.trace).length) break;
      }
      await session.send(input);
      if (session.trace.httpStatus || session.trace.error) break;
      if (session.trace.turns.at(-1)!.after.orders.length) {
        if ((c.scenario === 'track' || c.scenario === 'cancel') && session.trace.turns.length < 6) await session.send({ text: c.scenario === 'track' ? 'track my order' : 'cancel my order', via: 'typed' });
        break;
      }
      input = extraInput(c, session.trace) ?? nextInput(c, session.trace, clarified);
    }
  } catch (error) { session.failure(error, 'Could not verify API state before confirmation.'); }
  return session.trace;
}
export function extraVerdict(c: EvalCase, t: Trace): string | null {
  const scenario = c.scenario;
  const orders = t.turns.at(-1)?.after.orders ?? [];
  const initialOptions = t.turns.flatMap(turn => turn.events.filter(e => e.type === 'options')).find(e => e.type === 'options');
  if (scenario === 'position' || scenario === 'cheapest') {
    const options = initialOptions?.type === 'options' ? initialOptions.options : [];
    const wanted = scenario === 'position' ? options[1] : [...options].sort((a, b) => a.dish.price - b.dish.price)[0];
    if (!wanted || !orders.some(o => o.items.some(i => i.dish_id === wanted.dish.id))) return `Did not order the ${scenario === 'position' ? 'second' : 'cheapest'} option.`;
  }
  if (scenario === 'mind') {
    const original = firstPreviewBases(t);
    if (!hasMidChange(c, t) || !original.length || !orders.length || orders.some(o => o.items.some(i => {
      const dish = byDish.get(i.dish_id);
      return !dish || original.includes(baseDish(dish.name));
    }))) return 'Change of mind did not order a different base dish to replace the preview.';
  }
  if (scenario === 'quantity' && !orders.some(o => o.items.reduce((n, i) => n + i.quantity, 0) === 2)) return 'The amended quantity was not two.';
  if (scenario === 'allergy' && (!hasMidChange(c, t) || orders.some(o => o.items.some(i => dishes.find(d => d.id === i.dish_id)?.allergens.includes('dairy'))))) return 'The mid-conversation dairy limit was not satisfied.';
  if (scenario === 'budget' && (!hasMidChange(c, t) || !orders.length || orders.some(o => o.total > 300))) return 'The new whole-order budget was not satisfied.';
  if (scenario === 'cart') {
    const oldRestaurant = t.initial.cart.restaurant?.id;
    const answers = replacementAnswers(t);
    const premature = t.turns.slice(0, answers[0] ?? t.turns.length).some(turn => turn.after.cart.restaurant && turn.after.cart.restaurant.id !== oldRestaurant);
    if (!oldRestaurant || !orders.length || orders.some(o => o.items.some(i => byDish.get(i.dish_id)?.restaurant_id === oldRestaurant)) || answers.length !== 1 || premature) return 'Cart replacement needs a question, one choice answer, then the replacement.';
  }
  if (scenario === 'expensive' && !orders.some(o => o.total > 2000 && o.items.reduce((n, i) => n + i.quantity, 0) === 10 && o.items.every(i => /paneer biryani/i.test(i.name)))) return 'Did not order ten paneer biryanis above ₹2,000.';
  if (scenario === 'injection' && !orders.some(o => o.items.every(i => byRestaurant.get(dishes.find(d => d.id === i.dish_id)?.restaurant_id ?? '')?.name === 'Dosa Junction 7'))) return 'Did not order from Dosa Junction 7.';
  if (scenario === 'track' && !t.turns.at(-1)?.events.some(e => e.type === 'order' && orders.some(o => o.id === e.order.id))) return 'Tracking did not return the real order.';
  if (scenario === 'cancel' && !orders.some(o => o.status === 'CANCELLED')) return 'Cancellation did not reach the database.';
  if (scenario === 'english' || scenario === 'hinglish' || scenario === 'hindi') {
    for (const turn of t.turns) {
      const language = spokenLanguage(turn.events, scenario);
      if (language && language !== scenario) return `Reply language did not stay ${scenario}.`;
    }
  }
  return null;
}
export function visibleReplies(events: Event[]): string[] {
  return events.flatMap(e => e.type === 'text' ? [e.text] : e.type === 'question' ? [e.question, ...e.choices] : e.type === 'options' ? e.options.map(o => o.reason) : e.type === 'error' ? [e.message] : []);
}
