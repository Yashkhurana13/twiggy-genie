import { describe, expect, it, vi } from 'vitest';
import { TurnTools } from '@/genie/local-tools';
import { basicMode } from '@/genie/basic-mode';
import { freshConversation, readTurnRules } from '@/genie/conversation';
import type { GenieEvent } from '@/genie/events';
import { dish, restaurant, cart, profile } from '../components/fixtures';

const reason = 'No chicken biryani is sold in Delhi. Ask the user whether to try a different dish.';
function setup(match: (args: Record<string, unknown>) => boolean) {
  const state = freshConversation();
  state.messages = [{ role: 'user', text: 'chicken biryani, budget 500, 450 per plate, within 30 minutes, no peanuts' }];
  readTurnRules(state, state.messages[0].text);
  const events: GenieEvent[] = [];
  const call = vi.fn(async (_name: string, args: Record<string, unknown>) => ({
    restaurants: match(args) ? [{ restaurant: { ...restaurant, city: 'Delhi' }, dishes: [{ ...dish, name: 'Veg Biryani', eta_minutes: 25 }] }] : [],
    profile_rules: { diet: profile.diet, allergens: profile.allergens }, rules: cart.rules, reason: match(args) ? null : reason, relax_filter: match(args) ? null : 'query',
  }));
  const tools = new TurnTools({ profile: { ...profile, city: 'Delhi' }, state, cart: { ...cart, restaurant: null, items: [], total: 0 }, mcp: { call, definitions: [], close: async () => {} }, emit: event => events.push(event), guard: async () => {}, text: state.messages[0].text });
  return { state, tools, call, events };
}
describe('empty-search alternatives', () => {
  it('tries individual query words last-first, then removes query and cuisine while preserving all other limits', async () => {
    const s = setup(args => !args.query && !args.cuisine);
    const result = await s.tools.call('search_restaurants', { query: 'chicken biryani', cuisine: 'Biryani', max_price: 450, max_eta_minutes: 30 });
    expect(s.call.mock.calls.map(([, args]) => args.query)).toEqual(['chicken biryani', 'biryani', 'chicken', undefined]);
    expect(s.call.mock.calls.at(-1)?.[1]).not.toHaveProperty('cuisine');
    for (const [, args] of s.call.mock.calls) expect(args).toMatchObject({ max_total: 500, max_price: 450, max_eta_minutes: 30, exclude_allergens: ['peanut'] });
    expect(result).toMatchObject({ dishes: [], reason, relax_filter: 'query', alternatives: [{ id: dish.id, name: 'Veg Biryani', eta: 25 }] });
    expect(s.tools.searchFailures).toBe(1); expect(s.state.dishes[0].dish.name).toBe('Veg Biryani');
    expect(s.events.filter(event => event.type === 'tool_start' || event.type === 'tool_end')).toHaveLength(2);
  });
  it('stops at the first successful alternative query', async () => {
    const s = setup(args => args.query === 'biryani');
    await s.tools.call('search_restaurants', { query: 'chicken biryani' });
    expect(s.call.mock.calls.map(([, args]) => args.query)).toEqual(['chicken biryani', 'biryani']);
  });
  it('caps remembered and model-visible alternatives at six safe dishes', async () => {
    const s = setup(() => false);
    s.call.mockImplementation(async (_name, args) => ({
      restaurants: args.query === 'biryani' ? Array.from({ length: 3 }, (_, r) => ({ restaurant: { ...restaurant, id: `R${r}`, city: 'Delhi' }, dishes: Array.from({ length: 3 }, (_, d) => ({ ...dish, id: `D${r}${d}`, restaurant_id: `R${r}`, eta_minutes: 25 })) })) : [],
      profile_rules: { diet: profile.diet, allergens: profile.allergens }, rules: cart.rules, reason, relax_filter: 'query',
    }));
    const result = await s.tools.call('search_restaurants', { query: 'chicken biryani' });
    expect(result).toMatchObject({ dishes: [], alternatives: expect.any(Array) });
    expect(s.tools.lastAlternatives).toHaveLength(6); expect(s.state.dishes).toHaveLength(6);
    expect(JSON.stringify(result)).not.toContain('D20');
  });
  it('also widens a cuisine-only empty search, but never retries an unqualified search', async () => {
    const s = setup(args => !args.cuisine);
    await s.tools.call('search_restaurants', { cuisine: 'Seafood' }); expect(s.call).toHaveBeenCalledTimes(2);
    const empty = setup(() => false); await empty.tools.call('search_restaurants', {}); expect(empty.call).toHaveBeenCalledTimes(1);
  });
  it.each(['english', 'hinglish', 'hindi'] as const)('Basic mode has its own search allowance and explains alternatives in %s without adding them', async language => {
    const s = setup(args => !args.query && !args.cuisine); s.state.language = language; s.tools.searchFailures = 2;
    await basicMode(s.tools, 'chicken biryani');
    const spoken = s.events.filter(event => event.type === 'text').map(event => event.text).join(' ');
    expect(spoken).toContain('chicken biryani'); expect(spoken).toContain('Delhi');
    expect(spoken).toMatch(language === 'hindi' ? /नहीं/ : language === 'hinglish' ? /nahi/ : /No/);
    const options = s.events.find(event => event.type === 'options');
    expect(options?.type === 'options' && options.options[0].dish.name).toBe('Veg Biryani');
    expect(s.call.mock.calls.every(([name]) => name === 'search_restaurants')).toBe(true);
    expect(s.tools.searchFailures).toBe(2);
  });
});
