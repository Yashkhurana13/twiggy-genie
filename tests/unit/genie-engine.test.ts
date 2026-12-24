import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runTurn } from '@/genie/engine';
import { freshConversation, type Conversation } from '@/genie/conversation';
import { AllModelsBusy } from '@/genie/model-router';
import type { GenieEvent } from '@/genie/events';
import type { McpConnection } from '@/genie/mcp-client';
import { scriptedModel } from '../helpers/genie-model';
import { cart, dish, restaurant, profile, order } from '../components/fixtures';

const mocks = vi.hoisted(() => ({ take: vi.fn(), save: vi.fn(), release: vi.fn(), open: vi.fn(), reserve: vi.fn(), refund: vi.fn(), usual: vi.fn() }));
vi.mock('@/genie/conversation', async original => ({ ...await original<typeof import('@/genie/conversation')>(), takeConversation: mocks.take, assertOwner: async () => {}, saveConversation: mocks.save, releaseConversation: mocks.release }));
vi.mock('@/genie/mcp-client', async original => ({ ...await original<typeof import('@/genie/mcp-client')>(), openMcp: mocks.open }));
vi.mock('@/core/rate-limit', () => ({ reserveLimits: mocks.reserve, releaseLimits: mocks.refund }));
vi.mock('@/core/orders', () => ({ usualOrders: mocks.usual }));
let state: Conversation;
let realCart: typeof cart;
let calls: string[];
let closed: boolean;
const preview = () => ({ ...realCart, address: 'MG Road', confirmation_id: 'private-id-never-in-the-model', expires_at: new Date(Date.now() + 600000).toISOString(), needs_acknowledgement: false, reasons: [] });
async function collect(input: Parameters<typeof runTurn>[1], model: Parameters<typeof runTurn>[2] extends infer E ? NonNullable<E> extends { model?: infer M } ? M : never : never, signal?: AbortSignal) {
  const events: GenieEvent[] = []; for await (const event of runTurn(profile, input, { origin: 'http://127.0.0.1:3000', model, signal })) events.push(event); return events;
}
beforeEach(() => {
  vi.clearAllMocks(); state = freshConversation(); realCart = { ...cart, items: [], total: 0 }; calls = []; closed = false;
  mocks.take.mockImplementation(async () => ({ state, owner: 'owner' })); mocks.reserve.mockResolvedValue({ keys: ['key'], windowStart: new Date(), over: false }); mocks.usual.mockResolvedValue([]);
  const definitions = [
    { name: 'search_restaurants', inputSchema: { type: 'object', properties: { query: { type: 'string' } }, additionalProperties: false } },
    { name: 'add_to_cart', inputSchema: { type: 'object', properties: { dish_id: { type: 'string' }, quantity: { type: 'number' } }, required: ['dish_id'] } },
    { name: 'preview_order', inputSchema: { type: 'object', properties: {} } },
    { name: 'place_order', inputSchema: { type: 'object', properties: { confirmation_id: { type: 'string' } } } },
  ];
  const connection: McpConnection = { definitions: definitions as McpConnection['definitions'], call: async name => {
    calls.push(name);
    if (name === 'view_cart') return realCart;
    if (name === 'track_order') return null;
    if (name === 'search_restaurants') return { restaurants: [{ restaurant, dishes: [{ ...dish, eta_minutes: 25 }, { ...dish, id: 'D0002', name: 'Another dish', eta_minutes: 20 }] }], profile_rules: { diet: profile.diet, allergens: [] }, rules: cart.rules, reason: null, relax_filter: null };
    if (name === 'add_to_cart') { realCart = cart; return realCart; }
    if (name === 'preview_order') return preview();
    if (name === 'place_order') return order;
    throw new Error('Unexpected tool');
  }, close: async () => { closed = true; } };
  mocks.open.mockResolvedValue(connection);
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('Genie turn coordinator with the actual AI SDK', () => {
  it('never calls the model for a waiting yes and never exposes its secret in detail', async () => {
    realCart = cart; state.pending = { preview: preview(), stage: 'first' };
    const fake = scriptedModel([]); const events = await collect({ text: 'yes', via: 'typed' }, fake.model);
    expect(fake.inputs).toHaveLength(0); expect(calls.filter(name => name === 'place_order')).toHaveLength(1);
    expect(events.some(e => e.type === 'order')).toBe(true); expect(JSON.stringify(events.filter(e => e.type === 'tool_end'))).not.toContain('private-id');
    expect(closed).toBe(true); expect(mocks.release).toHaveBeenCalled();
  });
  it('holds text chunks for checking and replaces false claims in the requested language', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fake = scriptedModel([{ text: 'Order placed. Costs ₹99999.' }]);
    const events = await collect({ text: 'kuch chahiye', via: 'typed' }, fake.model);
    expect(events.filter(e => e.type === 'text').map(e => e.text).join(' ')).not.toMatch(/Order placed|99999/);
    expect(events.some(e => e.type === 'text' && e.text.includes('batayein'))).toBe(true);
    expect(warn).toHaveBeenCalledWith({ reason: 'No order exists.' });
  });
  it('previews a real cart change even when the model forgets', async () => {
    state.dishes = [{ dish, restaurant, eta_minutes: 25 }];
    const fake = scriptedModel([{ calls: [{ name: 'add_to_cart', input: { dish_id: dish.id, quantity: 1 } }] }, { text: 'Here you go.' }]);
    const events = await collect({ text: 'choose it', via: 'typed' }, fake.model);
    expect(events.some(e => e.type === 'preview')).toBe(true); expect(state.pending?.preview.total).toBe(cart.total);
    expect(JSON.stringify(fake.inputs)).not.toContain('private-id-never-in-the-model');
  });
  it('does not repeat an add when the model fails after changing the cart', async () => {
    state.dishes = [{ dish, restaurant, eta_minutes: 25 }];
    const fake = scriptedModel([{ calls: [{ name: 'add_to_cart', input: { dish_id: dish.id, quantity: 1 } }] }, { fail: new Error('failed') }]);
    const events = await collect({ text: 'first one', via: 'typed' }, fake.model);
    expect(calls.filter(name => name === 'add_to_cart')).toHaveLength(1); expect(events.some(e => e.type === 'preview')).toBe(true);
  });
  it('Basic mode takes over when all models are busy', async () => {
    const fake = scriptedModel([{ fail: new AllModelsBusy() }]); const events = await collect({ text: 'spicy food', via: 'typed' }, fake.model);
    expect(events).toContainEqual({ type: 'mode', mode: 'basic', model: null }); expect(events.some(e => e.type === 'options')).toBe(true);
  });
  it('stops batched tools immediately after showing options', async () => {
    state.dishes = [{ dish, restaurant, eta_minutes: -1 }];
    const fake = scriptedModel([{ calls: [
      { name: 'show_options', input: { message: 'Choose one.', options: [{ dish_id: dish.id, reason: 'Matches your rules.' }] } },
      { name: 'add_to_cart', input: { dish_id: dish.id, quantity: 1 } },
    ] }]);
    const events = await collect({ text: 'options please', via: 'typed' }, fake.model);
    expect(events.some(e => e.type === 'options')).toBe(true);
    expect(calls.filter(name => name === 'add_to_cart')).toHaveLength(0);
  });
  it('does not ask for confirmation when an empty cart cannot have a preview', async () => {
    const fake = scriptedModel([{ text: 'Ready to confirm?' }]);
    const events = await collect({ text: 'food', via: 'typed' }, fake.model);
    expect(events.filter(e => e.type === 'text').map(e => e.text).join()).not.toContain('Ready to confirm?');
    expect(events.some(e => e.type === 'text' && e.text.includes('empty'))).toBe(true);
  });
  it('removes search after two empty searches and caps a turn at eight steps', async () => {
    const connection = await mocks.open(); const actual = connection.call;
    connection.call = async (name: string, args: Record<string, unknown>) => name === 'search_restaurants' ? { restaurants: [], profile_rules: { diet: profile.diet, allergens: [] }, rules: cart.rules, reason: null, relax_filter: null } : actual(name, args);
    const fake = scriptedModel(Array.from({ length: 10 }, () => ({ calls: [{ name: 'search_restaurants', input: {} }] })));
    const events = await collect({ text: 'food', via: 'typed' }, fake.model);
    expect(fake.inputs).toHaveLength(8); expect(fake.inputs[2].tools?.some(t => t.type === 'function' && t.name === 'search_restaurants')).toBe(false);
    expect(events.some(e => e.type === 'text')).toBe(true);
  });
  it('counts a plain-text question and prevents another clarification next turn', async () => {
    const first = await collect({ text: 'hello', via: 'typed' }, scriptedModel([{ text: 'What would you like?' }]).model);
    expect(first.some(e => e.type === 'question')).toBe(true);
    expect(state.clarifyStreak).toBe(1);
    const second = await collect({ text: 'not sure', via: 'typed' }, scriptedModel([{ text: 'Which cuisine?' }]).model);
    expect(second.some(e => e.type === 'question')).toBe(false);
    expect(second.some(e => e.type === 'options')).toBe(true);
  });
  it('uses Basic mode after the 45-second deadline before any useful output', async () => {
    vi.useFakeTimers();
    vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms => {
      const abort = new AbortController(); setTimeout(() => abort.abort(new DOMException('Timed out', 'TimeoutError')), ms); return abort.signal;
    });
    const fake = scriptedModel([{ waitForAbort: true }]);
    const running = collect({ text: 'spicy food', via: 'typed' }, fake.model);
    await vi.advanceTimersByTimeAsync(0); expect(fake.inputs).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(45000);
    const events = await running; expect(fake.aborted).toBe(true);
    expect(events).toContainEqual({ type: 'mode', mode: 'basic', model: null });
    expect(events.some(e => e.type === 'options')).toBe(true);
  });
  it('keeps current cart and option data out of the system prompt', async () => {
    realCart = cart; state.options = [{ dish, restaurant, eta_minutes: 25, reason: 'Safe' }];
    const fake = scriptedModel([{ text: 'Ready to confirm?' }]);
    const events = await collect({ text: 'show cart', via: 'typed' }, fake.model);
    const systems = fake.inputs[0].prompt.filter(m => m.role === 'system');
    expect(JSON.stringify(systems)).not.toContain(dish.name);
    expect(fake.inputs[0].prompt.some(m => m.role === 'tool')).toBe(true);
    expect(fake.inputs[0].maxOutputTokens).toBe(500); expect(fake.inputs[0].temperature).toBe(0.4);
    expect(events.some(e => e.type === 'preview')).toBe(true);
  });
  it('cancels a disconnected model and saves a fresh preview for an already changed cart', async () => {
    state.dishes = [{ dish, restaurant, eta_minutes: 25 }];
    const fake = scriptedModel([{ calls: [{ name: 'add_to_cart', input: { dish_id: dish.id, quantity: 1 } }] }, { waitForAbort: true }]);
    const abort = new AbortController(); const running = collect({ text: 'this one', via: 'typed' }, fake.model, abort.signal);
    await vi.waitFor(() => expect(fake.inputs).toHaveLength(2)); abort.abort(); await running;
    expect(fake.aborted).toBe(true); expect(state.pending).not.toBeNull(); expect(calls.filter(name => name === 'add_to_cart')).toHaveLength(1); expect(closed).toBe(true);
  });
});
