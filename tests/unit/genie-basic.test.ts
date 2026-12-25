import { describe, expect, it, vi } from 'vitest';
import { basicMode } from '@/genie/basic-mode';
import { TurnTools } from '@/genie/local-tools';
import { freshConversation } from '@/genie/conversation';
import type { GenieEvent } from '@/genie/events';
import { dish, restaurant, cart, profile } from '../components/fixtures';

function setup(text = 'second one') {
  const state = freshConversation();
  state.options = [{ dish, restaurant, eta_minutes: 25, reason: 'Safe choice' }];
  state.dishes = state.options;
  const events: GenieEvent[] = [];
  const call = vi.fn(async (name: string): Promise<unknown> => name === 'preview_order' ? { ...cart, confirmation_id: 'private', address: 'MG Road', expires_at: new Date(Date.now() + 600000).toISOString(), needs_acknowledgement: false, reasons: [] } : cart);
  const tools = new TurnTools({ profile, state, cart, mcp: { call, definitions: [], close: async () => {} }, emit: event => events.push(event), guard: async () => {}, text });
  return { state, events, call, tools };
}

describe('Basic mode uses the same commerce lane', () => {
  it('uses a saved portion count for a numbered choice', async () => {
    const s = setup('first one');
    s.state.options = s.state.options.map(row => ({ ...row, quantity: 3 }));
    await basicMode(new TurnTools({ ...s.tools.settings, text: 'first one' }), 'first one');
    expect(s.call).toHaveBeenCalledWith('add_to_cart', expect.objectContaining({ quantity: 3 }));
  });
  it('keeps a numbered option separate from a portion count', async () => {
    const s = setup('2');
    s.state.options = [1, 2].map(n => ({ dish: { ...dish, id: `D000${n}` }, restaurant, eta_minutes: 25, reason: 'Spicy', quantity: 3 })); s.state.dishes = s.state.options;
    await basicMode(new TurnTools({ ...s.tools.settings, text: '2' }), '2');
    expect(s.call).toHaveBeenCalledWith('add_to_cart', expect.objectContaining({ dish_id: 'D0002', quantity: 3 }));
  });
  it('keeps greetings warm without searching or asking two questions in a row', async () => {
    const s = setup('hello'); await basicMode(s.tools, 'hello');
    expect(s.events.filter(event => event.type === 'question')).toHaveLength(1);
    s.state.clarifyStreak = 1;
    await basicMode(new TurnTools({ ...s.tools.settings, cart }), 'hello');
    expect(s.events.filter(event => event.type === 'question')).toHaveLength(1); expect(s.call).not.toHaveBeenCalled();
  });
  it('chooses a saved option by number and makes a preview', async () => {
    const s = setup(); await basicMode(s.tools, 'first one');
    expect(s.call).toHaveBeenCalledWith('add_to_cart', expect.objectContaining({ dish_id: dish.id, quantity: 1 }));
    expect(s.events.some(e => e.type === 'preview')).toBe(true);
  });
  it('sets quantities and removes without repeating an add', async () => {
    const s = setup(); await basicMode(s.tools, 'make it two');
    expect(s.call).toHaveBeenCalledWith('update_cart_item', expect.objectContaining({ quantity: 2, dish_id: dish.id }));
    expect(s.call.mock.calls.some(([name]) => name === 'add_to_cart')).toBe(false);
    const remove = setup(); await basicMode(remove.tools, `remove ${dish.name}`);
    expect(remove.call).toHaveBeenCalledWith('update_cart_item', expect.objectContaining({ quantity: 0, dish_id: dish.id }));
  });
  it.each([1, 2])('asks before a Basic-mode swap replaces a different restaurant, leaving all %s old items intact', async count => {
    const text = `swap ${dish.name} for biryani`;
    const s = setup(text);
    const current = { ...cart, items: Array.from({ length: count }, (_, i) => ({ ...cart.items[0], dish: { ...dish, id: `${dish.id}-${i}` } })) };
    s.tools.cart = current;
    s.call.mockImplementation(async name => name === 'search_restaurants' ? { restaurants: [{ restaurant: { ...restaurant, id: 'other', name: 'Other kitchen' }, dishes: [{ ...dish, id: 'other-dish', restaurant_id: 'other', eta_minutes: 25 }] }], profile_rules: { diet: profile.diet, allergens: [] }, rules: cart.rules, reason: null, relax_filter: null } : cart);
    await basicMode(s.tools, text);
    expect(s.events.some(event => event.type === 'question')).toBe(true);
    expect(s.call.mock.calls.map(([name]) => name)).toEqual(['search_restaurants']);
    expect(s.tools.cart).toEqual(current);
  });
  it.each(['yes', 'ok', 'yes but make it 3'])('asks for food instead of searching for the acknowledgement %s', async text => {
    const s = setup(text); s.state.options = []; s.tools.cart = { ...cart, restaurant: null, items: [], total: 0 };
    await basicMode(s.tools, text);
    expect(s.events.some(event => event.type === 'question')).toBe(true);
    expect(s.call).not.toHaveBeenCalled();
    s.state.clarifyStreak = 1;
    const next = new TurnTools({ ...s.tools.settings, cart: s.tools.cart });
    s.call.mockResolvedValue({ restaurants: [{ restaurant, dishes: [{ ...dish, eta_minutes: 25 }, { ...dish, id: 'second', eta_minutes: 20 }] }], profile_rules: { diet: profile.diet, allergens: [] }, rules: cart.rules, reason: null, relax_filter: null });
    await basicMode(next, text);
    expect(s.events.some(event => event.type === 'options')).toBe(true);
  });
  it.each(['hinglish', 'hindi'] as const)('explains an unavailable dish accurately in %s', async language => {
    const text = language === 'hindi' ? 'chicken biryani चाहिए' : 'mujhe chicken biryani chahiye';
    const s = setup(text); s.state.language = language; s.state.messages = [{ role: 'user', text }];
    s.call.mockResolvedValue({ restaurants: [], profile_rules: { diet: profile.diet, allergens: [] }, rules: cart.rules, reason: 'No chicken biryani is sold in Delhi. Ask the user whether to try a different dish.', relax_filter: 'query' });
    const tools = new TurnTools({ ...s.tools.settings, profile: { ...profile, city: 'Delhi' } });
    await basicMode(tools, text);
    const line = s.events.filter(event => event.type === 'text').map(event => event.text).join(' ');
    expect(line).toContain('chicken biryani'); expect(line).toContain('Delhi'); expect(line).not.toMatch(/closed|band|No safe match/);
    expect(line).toMatch(language === 'hindi' ? /नहीं/ : /nahi/);
  });
  it('chooses best rated, cheapest and fastest across all search results', async () => {
    const s = setup();
    s.call.mockResolvedValue({ restaurants: Array.from({ length: 13 }, (_, i) => ({
      restaurant: { ...restaurant, id: `R${i}` },
      dishes: [{ ...dish, id: `choice-${i}`, restaurant_id: `R${i}`, rating: i === 0 ? 5 : 4, price: i === 12 ? 50 : 350, eta_minutes: i === 11 ? 1 : 30 }],
    })), profile_rules: { diet: profile.diet, allergens: [] }, rules: cart.rules, reason: null, relax_filter: null });
    await basicMode(s.tools, 'spicy food');
    const options = s.events.find(e => e.type === 'options');
    expect(options?.type === 'options' && options.options.map(row => row.dish.id)).toEqual(['choice-0', 'choice-12', 'choice-11']);
  });
  it('asks only once, then searches even without an answer', async () => {
    const s = setup(); await basicMode(s.tools, '');
    expect(s.events.some(e => e.type === 'question')).toBe(true);
    s.state.clarifyStreak = 1;
    const next = new TurnTools({ ...s.tools.settings, cart });
    s.call.mockImplementation(async (name) => name === 'search_restaurants' ? ({ restaurants: [{ restaurant, dishes: [{ ...dish, eta_minutes: 25 }] }], profile_rules: { diet: profile.diet, allergens: [] }, rules: cart.rules, reason: null, relax_filter: null }) : name === 'preview_order' ? { ...cart, confirmation_id: 'private', address: 'MG Road', expires_at: new Date(Date.now() + 600000).toISOString(), needs_acknowledgement: false, reasons: [] } : cart);
    await basicMode(next, '');
    expect(s.call).toHaveBeenCalledWith('search_restaurants', expect.any(Object));
  });
});
