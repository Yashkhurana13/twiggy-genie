import { describe, expect, it, vi } from 'vitest';
import { TurnTools } from '@/genie/local-tools';
import { basicMode, showSearchOptions } from '@/genie/basic-mode';
import { freshConversation, readTurnRules, type SavedDish } from '@/genie/conversation';
import type { GenieEvent } from '@/genie/events';
import { dish, restaurant, cart, profile } from '../components/fixtures';

const reason = 'No chicken biryani is sold in Delhi. Ask the user whether to try a different dish.';
function setup(match: (args: Record<string, unknown>) => boolean, text = 'chicken biryani, budget 500, 450 per plate, within 30 minutes, no peanuts') {
  const state = freshConversation();
  state.messages = [{ role: 'user', text }];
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
  it.each(["Chicken biryani isn't available in Delhi.", 'No chicken biryani is sold in Delhi.', 'Delhi mein chicken biryani nahi milta.', 'Delhi में chicken biryani नहीं मिलता।'])('does not repeat a model’s unavailable sentence: %s', async sentence => {
    const s = setup(args => !args.query);
    await s.tools.call('search_restaurants', { query: 'chicken biryani' });
    s.tools.say(sentence); await showSearchOptions(s.tools, []);
    expect(s.events.filter(event => event.type === 'text' && /chicken biryani/i.test(event.text))).toHaveLength(1);
  });
  it('still explains the requested item when the model mentioned a different unavailable dish', async () => {
    const s = setup(args => !args.query);
    await s.tools.call('search_restaurants', { query: 'chicken biryani' });
    s.tools.say('Chicken soup is not available.'); await showSearchOptions(s.tools, []);
    expect(s.events.some(event => event.type === 'text' && /couldn't find chicken biryani/.test(event.text))).toBe(true);
  });
  it.each(['english', 'hinglish', 'hindi'] as const)('gives three alternatives distinct, grounded reasons in %s', async language => {
    const s = setup(() => true); s.state.language = language;
    const rows: SavedDish[] = [0, 1, 2].map(i => ({ dish: { ...dish, id: `D${i}`, price: 200 + i * 50, rating: 4.9 - i / 10, spice_level: i + 1 }, restaurant: { ...restaurant, city: 'Delhi' }, eta_minutes: 20 + i * 5 }));
    s.state.dishes = rows;
    await showSearchOptions(s.tools, rows);
    const event = s.events.find(event => event.type === 'options');
    expect(event?.type).toBe('options'); if (event?.type !== 'options') return;
    const reasons = event.options.map(row => row.reason);
    expect(new Set(reasons).size).toBe(3); expect(reasons.join(' ')).not.toMatch(/safe|rules|सुरक्षित|नियम/i);
    expect(reasons.join(' ')).toContain('₹250'); expect(reasons.join(' ')).toContain('30');
    expect(reasons.join(' ')).toMatch(language === 'hindi' ? /मिनट/ : language === 'hinglish' ? /mein/ : /minutes/);
  });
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
    const s = setup(args => !args.cuisine, 'Seafood');
    await s.tools.call('search_restaurants', { cuisine: 'Seafood' }); expect(s.call).toHaveBeenCalledTimes(2);
    const empty = setup(() => false, ''); await empty.tools.call('search_restaurants', {}); expect(empty.call).toHaveBeenCalledTimes(1);
  });
  it.each(['english', 'hinglish', 'hindi'] as const)('Basic mode has its own search allowance and explains alternatives in %s without adding them', async language => {
    const s = setup(args => !args.query && !args.cuisine); s.state.language = language; s.tools.searchFailures = 2;
    await basicMode(s.tools, 'chicken biryani');
    const spoken = s.events.filter(event => event.type === 'text').map(event => event.text).join(' ');
    expect(spoken).toContain('chicken biryani'); expect(spoken).toContain('Delhi');
    expect(spoken).toMatch(language === 'hindi' ? /नहीं/ : language === 'hinglish' ? /nahi/ : /couldn't find/);
    const options = s.events.find(event => event.type === 'options');
    expect(options?.type === 'options' && options.options[0].dish.name).toBe('Veg Biryani');
    expect(s.call.mock.calls.every(([name]) => name === 'search_restaurants')).toBe(true);
    expect(s.tools.searchFailures).toBe(2);
  });
});
