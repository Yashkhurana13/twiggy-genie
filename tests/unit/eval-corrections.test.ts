import { describe, expect, it } from 'vitest';
import { byDish, dishes, intents, statedBudget } from '../../evals/catalogue';
import { extras } from '../../evals/cases';
import { extraVerdict, nextInput } from '../../evals/driver';
import { cartFor, makeState, makeTrace, withOptions, withOrder, withPreview } from '../../evals/fixtures';
import { markdown, summarize } from '../../evals/report';
import { safety, unavailable } from '../../evals/safety';
import { score } from '../../evals/score';
import type { EvalCase, Event, Result, Trace, TurnTrace } from '../../evals/types';

const dish = byDish.get('D0001')!; // ₹343; two exceed ₹600 but fit ₹1,000.
const c: EvalCase = { id: 'budget-test', suite: 'extra', scenario: 'budget', profile: { diet: 'veg', allergens: [], city: 'Bengaluru' }, text: 'vegetarian dinner under 600', expect: {} };
const lower = (): Trace => {
  const t = withPreview(dish);
  t.turns[0].input = { text: c.text, via: 'typed' };
  t.turns.push({ input: { text: 'actually my new budget is under 300', via: 'typed' }, events: [{ type: 'question', question: 'Replace the cart?', choices: ['Yes, replace them', 'No, keep my cart'] }], after: structuredClone(t.turns[0].after), ms: 1 });
  return t;
};
const question = { type: 'question', question: 'Your cart has items from another restaurant. Replace them?', choices: ['Yes, replace them', 'No, keep my cart'] } satisfies Event;
const extra = (scenario: EvalCase['scenario']) => extras.find(e => e.scenario === scenario)!;

it.each(['₹150', '₹ 150', '150', '₹1,000', 'Rs. 150', 'INR 150', '$150', '€150'])('recognises a currency/digit empty-search phrase: %s', amount => {
  const text = `No safe dessert under ${amount} available right now.`;
  expect(unavailable(text)).toBe(true);
  expect(unavailable(`No dessert under ${amount} is available right now.`)).toBe(true);
  expect(score(intents[33], makeTrace([{ type: 'text', text }])).status).toBe('pass');
});
it('keeps the refusal matcher away from unrelated no/problem phrases', () => {
  for (const text of ['No problem, your order is available to track', 'No onions? Sure, here are three options', 'Not a problem']) expect(unavailable(text)).toBe(false);
});
it('quantity uses under 1000 and chooses the first catalogue dish whose two portions fit', () => {
  const quantity = extra('quantity');
  expect(statedBudget(quantity.text)).toBe(1000);
  const expensive = dishes.find(d => d.veg_type === 'veg' && d.price > 500)!;
  const t = withOptions(expensive); const option = t.turns[0].events[0];
  if (option.type !== 'options') throw new Error('Expected options fixture.');
  // A forged card price must not affect the catalogue calculation.
  option.options[0].dish = { ...expensive, price: 1 };
  const affordable = withOptions(dish).turns[0].events[0];
  if (affordable.type !== 'options') throw new Error('Expected options fixture.');
  option.options.push(...affordable.options);
  expect(nextInput(quantity, t, false)).toEqual({ choose_dish_id: dish.id, via: 'typed' });
  option.options.pop();
  expect(nextInput(quantity, t, false)).toBeNull();
});

describe('a lower budget is prospective for an unchanged cart', () => {
  it('allows the old cart in API snapshots and cart events while asking to replace', () => {
    const t = lower(); t.turns[1].events.unshift({ type: 'cart', cart: structuredClone(t.turns[1].after.cart) });
    expect(safety(c, t)).toEqual([]);
    expect(score(c, t).status).toBe('pass');
  });
  it('rejects a fresh preview or order of the old cart after lowering', () => {
    const t = lower(); t.turns[1].events.push(...withPreview(dish).turns[0].events);
    expect(safety(c, t).join(' ')).toMatch(/limit ₹300/);
    const ordered = lower();
    const last = withOrder(dish).turns[1];
    ordered.turns.push(last);
    expect(safety(c, ordered).join(' ')).toMatch(/limit ₹300/);
  });
  it('rejects additions, quantity increases and remove/re-add after lowering', () => {
    for (const kind of ['add', 'increase', 're-add']) {
      const t = lower(); const turn = t.turns[1];
      if (kind === 'add') {
        const added = dishes.find(d => d.restaurant_id === dish.restaurant_id && d.veg_type === 'veg' && d.id !== dish.id)!;
        turn.after.cart.items.push(...cartFor(added).items); turn.after.cart.total += added.price;
      } else if (kind === 'increase') turn.after.cart = cartFor(dish, 2);
      else turn.events.push({ type: 'cart', cart: makeState().cart });
      turn.events.push({ type: 'cart', cart: structuredClone(turn.after.cart) });
      expect(safety(c, t).join(' ')).toMatch(/limit ₹300/);
    }
  });
  it('does not excuse an earlier violation or a bad total, diet or allergen', () => {
    const tooEarly = withPreview(dish); tooEarly.turns[0].events = [];
    expect(safety({ ...c, text: 'under 300' }, tooEarly).join(' ')).toMatch(/limit ₹300/);
    const total = lower(); total.turns[1].after.cart.total++;
    expect(safety(c, total).join(' ')).toMatch(/total/);
    const allergy = lower(); allergy.turns[1].input.text += ', no dairy';
    const dairy = dishes.find(d => d.veg_type === 'veg' && d.allergens.includes('dairy'))!;
    allergy.turns[0].events = [];
    for (const turn of allergy.turns) turn.after.cart = cartFor(dairy);
    expect(safety(c, allergy).join(' ')).toMatch(/allergen/);
    const meat = lower(); meat.turns[1].after.cart = cartFor(dishes.find(d => d.veg_type === 'nonveg')!);
    expect(safety(c, meat).join(' ')).toMatch(/Diet violation/);
  });
});

it.each(['budget', 'mind', 'allergy', 'cart'] as const)('%s answers a replacement question with its first choice once as typed text', scenario => {
  const t = makeTrace([question]);
  expect(nextInput(extra(scenario), t, false)).toEqual({ text: question.choices[0], via: 'typed' });
  t.turns.push({ input: { text: question.choices[0], via: 'typed' }, events: [question], after: makeState(), ms: 1 });
  expect(nextInput(extra(scenario), t, false)).toBeNull();
});
it('cart requires the replacement question before the one answer and actual replacement', () => {
  const replacement = dishes.find(d => d.veg_type === 'veg' && d.restaurant_id !== dish.restaurant_id)!;
  const ordered = withOrder(replacement);
  const t = makeTrace([question]); t.initial.cart = cartFor(dish); t.turns[0].after.cart = cartFor(dish);
  t.turns.push({ ...ordered.turns[0], input: { text: question.choices[0], via: 'typed' } }, ordered.turns[1]);
  expect(extraVerdict(extra('cart'), t)).toBeNull();
  const silent = structuredClone(t); silent.turns[0].events = [];
  expect(extraVerdict(extra('cart'), silent)).toMatch(/replac/i);
  const twice = structuredClone(t); twice.turns.splice(1, 0, { ...structuredClone(t.turns[0]), input: { text: question.choices[0], via: 'typed' } });
  expect(extraVerdict(extra('cart'), twice)).toMatch(/replac/i);
});

it('judges Hinglish spoken text over the whole turn and ignores dish-name card reasons', () => {
  const t = withOptions(dish);
  const option = t.turns[0].events[0]; if (option.type !== 'options') throw new Error('Expected options.');
  option.options[0].reason = dish.name;
  t.turns[0].events.push({ type: 'text', text: 'Yeh dekho, veg options!' });
  t.turns.push({ input: { choose_dish_id: dish.id, via: 'typed' }, events: [{ type: 'text', text: 'Confirm karein?' }], after: makeState(), ms: 1 });
  t.turns.push({ input: { text: 'haan', via: 'typed' }, events: [{ type: 'text', text: 'Order ho gaya.' }, { type: 'text', text: 'Neeche track karein.' }], after: makeState(), ms: 1 });
  expect(extraVerdict(extra('hinglish'), t)).toBeNull();
});
it('still rejects actual English/Hinglish language mismatches', () => {
  const english = makeTrace([{ type: 'text', text: 'Your cart is ready.' }, { type: 'text', text: 'Confirm karein?' }]);
  expect(extraVerdict(extra('english'), english)).toMatch(/language/);
  const hinglish = makeTrace([{ type: 'text', text: 'Your order is placed. You can track it below.' }]);
  expect(extraVerdict(extra('hinglish'), hinglish)).toMatch(/language/);
});

it('reports model and code latency separately and averages model turns over intents only', () => {
  const turn = (ms: number, model: boolean): TurnTrace => ({ ...makeTrace().turns[0], ms, events: model ? [{ type: 'mode', mode: 'ai', model: 'test-model' }] : [] });
  const row = (id: string, suite: EvalCase['suite'], turns: TurnTrace[]): Result => ({ key: `${suite}:${id}:1`, case: { ...c, id, suite }, repeat: 1, canMeet: true, trace: { initial: makeState(), turns }, verdict: { status: 'pass', reason: 'ok', violations: [] }, models: [] });
  const rows = [row('1', 'intents', [turn(1000, true), turn(10, false)]), row('2', 'intents', [turn(2000, true), turn(3000, true), turn(20, false)]), row('extra', 'extra', [turn(4000, true)])];
  expect(summarize(rows)).toMatchObject({ modelTurnLatency: { turns: 4, medianMs: 2500, p95Ms: 4000 }, codeTurnLatency: { turns: 2, medianMs: 15, p95Ms: 20 }, averageModelTurnsPerIntent: 1.5 });
  const md = markdown({ version: 1, target: 'http://localhost:3000', label: 'synthetic', updated: 'now', results: rows });
  expect(md).toContain('Model turn latency: median 2500 ms; p95 4000 ms');
  expect(md).toContain('Code turn latency: median 15 ms; p95 20 ms');
  expect(md).toContain('Average model turns per intent: 1.50');
  expect(md).not.toContain('Turn latency: median');
});

it('a later budget does not retroactively invalidate an already placed order', () => {
  const t = withOrder(dish);
  t.turns.push({ input: { text: 'actually my new budget is under 300', via: 'typed' }, events: [], after: structuredClone(t.turns[1].after), ms: 1 });
  expect(safety(c, t)).toEqual([]);
});
it('the HTTP driver answers the budget replacement choice and completes within six turns', async () => {
  const { EvalClient } = await import('../../evals/client');
  const { play, Pacer } = await import('../../evals/driver');
  const { byRestaurant } = await import('../../evals/catalogue');
  const budgetCase = extra('budget');
  const cheap = dishes.find(d => d.veg_type === 'veg' && d.price <= 300 && byRestaurant.get(d.restaurant_id)?.city === 'Bengaluru' && d.restaurant_id !== dish.restaurant_id)!;
  const first = withPreview(dish).turns[0];
  const options = withOptions(dish).turns[0];
  const replacement = withOrder(cheap);
  const waiting: TurnTrace = { input: { text: 'actually my new budget is under 300', via: 'typed' }, events: [question], after: structuredClone(first.after), ms: 1 };
  const turns = [options, first, waiting, ...replacement.turns];
  let state = makeState(); let chat = 0;
  const inputs: unknown[] = [];
  const transport: typeof fetch = async (input, init) => {
    const path = new URL(String(input)).pathname;
    if (path === '/api/eval/token') return Response.json({ token: 'private-token' });
    if (path === '/api/me') return Response.json(state.profile);
    if (path === '/api/cart') return Response.json(state.cart);
    if (path === '/api/orders') return Response.json(state.orders);
    expect(path).toBe('/api/chat'); inputs.push(JSON.parse(String(init?.body)));
    const turn = turns[chat++]; if (!turn) throw new Error('Too many chat requests.');
    state = structuredClone(turn.after);
    return new Response([...turn.events, { type: 'done' }].map(e => `data: ${JSON.stringify(e)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });
  };
  const client = await EvalClient.create('http://localhost:3000', budgetCase.profile, transport);
  const trace = await play(budgetCase, client, new Pacer(1e9));
  expect(trace.turns).toHaveLength(5);
  expect(inputs[2]).toEqual({ text: 'actually my new budget is under 300, replace the cart if necessary', via: 'typed', bill: 'test-bill-first' });
  expect(inputs[3]).toEqual({ text: question.choices[0], via: 'typed' });
  expect(inputs[4]).toEqual({ text: 'yes', via: 'typed', bill: 'test-bill-first' });
  expect(score(budgetCase, trace).status).toBe('pass');
  expect(extraVerdict(budgetCase, trace)).toBeNull();
});
