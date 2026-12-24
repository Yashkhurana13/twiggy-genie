import { describe, expect, it, vi } from 'vitest';
import { basicMode } from '@/genie/basic-mode';
import { TurnTools } from '@/genie/local-tools';
import { freshConversation } from '@/genie/conversation';
import type { GenieEvent } from '@/genie/events';
import { dish, restaurant, cart, profile } from '../components/fixtures';

function setup() {
  const state = freshConversation();
  state.options = [{ dish, restaurant, eta_minutes: 25, reason: 'Safe choice' }];
  state.dishes = state.options;
  const events: GenieEvent[] = [];
  const call = vi.fn(async (name: string): Promise<unknown> => name === 'preview_order' ? { ...cart, confirmation_id: 'private', address: 'MG Road', expires_at: new Date(Date.now() + 600000).toISOString(), needs_acknowledgement: false, reasons: [] } : cart);
  const tools = new TurnTools({ profile, state, cart, mcp: { call, definitions: [], close: async () => {} }, emit: event => events.push(event), guard: async () => {}, text: 'second one' });
  return { state, events, call, tools };
}

describe('Basic mode uses the same commerce lane', () => {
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
    const s = setup(); await basicMode(s.tools, 'hello');
    expect(s.events.some(e => e.type === 'question')).toBe(true);
    s.state.clarifyStreak = 1;
    const next = new TurnTools({ ...s.tools.settings, cart });
    s.call.mockImplementation(async (name) => name === 'search_restaurants' ? ({ restaurants: [{ restaurant, dishes: [{ ...dish, eta_minutes: 25 }] }], profile_rules: { diet: profile.diet, allergens: [] }, rules: cart.rules, reason: null, relax_filter: null }) : name === 'preview_order' ? { ...cart, confirmation_id: 'private', address: 'MG Road', expires_at: new Date(Date.now() + 600000).toISOString(), needs_acknowledgement: false, reasons: [] } : cart);
    await basicMode(next, 'hello');
    expect(s.call).toHaveBeenCalledWith('search_restaurants', expect.any(Object));
  });
});
