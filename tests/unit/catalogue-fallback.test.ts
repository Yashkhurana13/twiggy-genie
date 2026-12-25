import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { readCatalogue, searchRestaurants, SearchOut } from '@/core/catalogue';
import { DishOut, RestaurantOut } from '@/core/schemas';
import type { Profile } from '@/core/types';
import { db } from '@/db/client';
import { tools as definitions } from '@/mcp/tools';
import { TurnTools } from '@/genie/local-tools';
import { freshConversation } from '@/genie/conversation';
import { dish, restaurant, profile, cart } from '../components/fixtures';
import restaurantData from '../../data/restaurants.json';
import dishData from '../../data/dishes.json';

type Row = Awaited<ReturnType<typeof readCatalogue>>[number];
const p: Profile = { ...profile, diet: 'nonveg', allergens: [] };
const junction = { ...restaurant, id: 'R007', name: 'Dosa Junction 7', lat: p.lat, lng: p.lng };
function row(name: string, id = name, owner = junction): Row {
  return { dish: { ...dish, id, name, restaurant_id: owner.id }, restaurant: owner };
}
const catalogue: Row[] = dishData.map(d => {
  const owner = restaurantData.find(r => r.id === d.restaurant_id)!;
  const city = RestaurantOut.parse({ ...owner, summary: '', deliverable: true }).city;
  return { dish: DishOut.parse(d), restaurant: { ...owner, city } };
});
let rows: Row[];
beforeEach(() => {
  rows = [row('Rasmalai (Large)'), row('Masala Dosa'), row('Chole Bhature'), row('Paneer Tikka'),
    row('Pav Bhaji'), row('Butter Chicken'), row('Idli Sambar'), row('Medu Vada'),
    row('Butter Naan'), row('Dal Makhani'), row('Veg Thali')];
  vi.spyOn(db, 'select').mockReturnValue({
    from: () => ({ innerJoin: () => ({ where: () => ({ orderBy: async () => rows.map(entry => ({
      ...entry, dish: { ...entry.dish, extra_allergens: [] },
    })) }) }) }),
  } as unknown as ReturnType<typeof db.select>);
});
afterEach(() => vi.restoreAllMocks());

it.each([
  ['Bengaluru', 'get me two rasmalais from Dosa Junction 7', 'Rasmalai'],
  ['Hyderabad', 'something from the best rated biryani place', 'Biryani'],
  ['Mumbai', 'pav bhaji with extra butter', 'Pav Bhaji'],
  ['Mumbai', 'thali for 4', 'Thali'],
  ['Bengaluru', '2x masala dosa', 'Masala Dosa'],
  ['Bengaluru', 'do plate chole bhature', 'Chole Bhature'],
  ['Hyderabad', 'biryani for 6 people', 'Biryani'],
] as const)('finds ordinary wording in %s: %s', async (city, query, name) => {
  rows = catalogue;
  const result = await searchRestaurants({ ...p, city }, { query });
  expect(result.restaurants[0]?.dishes[0].name).toContain(name);
  expect(result.restaurants.every(entry => entry.restaurant.city === city)).toBe(true);
  expect(result.relax_filter).toBeNull();
});

it.each('1 2 20 one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty ek do teen char paanch x2 2x plate plates portion portions serving servings log people'.split(' '))(
  'ignores quantity %s without a fallback note', async quantity => {
    const result = await searchRestaurants(p, { query: `${quantity} masala dosa` });
    expect(result.restaurants[0]?.dishes.map(d => d.name)).toEqual(['Masala Dosa']);
    expect(result.reason).toBeNull();
  },
);

it.each([
  ['chicken sushi', 'Butter Chicken', 'sushi'], ['paneer pizza please', 'Paneer Tikka', 'pizza'],
])('returns honest results after dropping unknown food: %s', async (query, name, ignored) => {
  const result = await searchRestaurants(p, { query });
  expect(result.restaurants[0]?.dishes.map(d => d.name)).toEqual([name]);
  expect(result.reason).toContain(ignored);
  expect(result.reason).toMatch(/exact match/i);
  expect(result.relax_filter).toBeNull();
  expect(SearchOut.safeParse(result).success).toBe(true);
  expect(definitions.search_restaurants.outputSchema.safeParse(result).success).toBe(true);
});

it.each([
  ['idli and vada', ['Idli Sambar', 'Medu Vada']],
  ['butter naan and dal makhani', ['Butter Naan', 'Dal Makhani']],
])('returns both requested foods for %s', async (query, names) => {
  const result = await searchRestaurants(p, { query });
  const found = result.restaurants.flatMap(entry => entry.dishes.map(d => d.name));
  expect(found).toEqual(expect.arrayContaining(names));
  expect(result.reason).toMatch(/exact match/i);
  expect(result.relax_filter).toBeNull();
});

it('returns idli and vada from the real city catalogue', async () => {
  rows = catalogue;
  const result = await searchRestaurants(p, { query: 'idli and vada' });
  const names = result.restaurants.flatMap(entry => entry.dishes.map(d => d.name));
  expect(names.some(name => name.includes('Idli'))).toBe(true);
  expect(names.some(name => name.includes('Vada'))).toBe(true);
});

it('ranks more matching words and whole base names before ratings', async () => {
  rows = [row('Pav Bhaji (Large)', 'pav', { ...junction, rating: 1 }),
    row('Butter Chicken', 'butter', { ...junction, id: 'butter', name: 'Other Shop', rating: 5 })];
  const result = await searchRestaurants(p, { query: 'pav bhaji extra butter' });
  expect(result.restaurants[0]?.dishes[0].id).toBe('pav');
  rows = [row('Butter Naan (Large)', 'whole'), row('Butter Chicken Makhani', 'partial')];
  rows[1].dish.rating = 5;
  const tied = await searchRestaurants(p, { query: 'butter naan dal makhani' });
  expect(tied.restaurants[0]?.dishes[0].id).toBe('whole');
});

it('keeps strict matches and their order even when partial dishes rate better', async () => {
  rows = [row('Pav Bhaji', 'exact'), row('Pav Bhaji (Large)', 'next'), row('Butter Chicken', 'partial')];
  rows[0].dish.rating = 4;
  rows[1].dish.rating = 3;
  rows[2].dish.rating = 5;
  const result = await searchRestaurants(p, { query: 'pav bhaji' });
  expect(result.restaurants[0].dishes.map(d => d.id)).toEqual(['exact', 'next']);
  expect(result.reason).toBeNull();
});

it('uses the whole catalogue vocabulary without dropping words sold only in another city', async () => {
  rows = [row('Paneer Tikka'), row('Paneer Pizza', 'elsewhere', { ...junction, city: 'Mumbai' })];
  const result = await searchRestaurants(p, { query: 'paneer pizza' });
  expect(result.restaurants[0]?.dishes[0].name).toBe('Paneer Tikka');
  expect(result.reason).toMatch(/exact match/i);
  expect(result.reason).toMatch(/partial/i);
  expect(result.restaurants.every(entry => entry.restaurant.city === 'Bengaluru')).toBe(true);
  // A globally known extra word forces partial matching; it must not be dropped silently.
  expect((await searchRestaurants(p, { query: 'pizza' })).restaurants).toEqual([]);
});

it('keeps adjacent-word spellings working when matching multiple foods', async () => {
  rows = [row('Rasmalai'), row('Masala Dosa')];
  const result = await searchRestaurants(p, { query: 'ras malai and dosa' });
  expect(result.restaurants.flatMap(entry => entry.dishes.map(d => d.name)))
    .toEqual(expect.arrayContaining(['Rasmalai', 'Masala Dosa']));
});

it('keeps quantity words when they are part of a matched restaurant name', async () => {
  rows = [row('Masala Dosa', 'named', { ...junction, name: 'Two People 7' })];
  const result = await searchRestaurants(p, { query: 'get me 2 masala dosas from Two People 7' });
  expect(result.restaurants[0]?.restaurant.name).toBe('Two People 7');
  expect(result.reason).toBeNull();
});

it.each(['sushi', 'pizza from the moon', 'moon sushi', 'get me 2 sushi please'])('keeps unknown-only queries empty: %s', async query => {
  const result = await searchRestaurants(p, { query });
  expect(result.restaurants).toEqual([]);
  expect(result.reason).toMatch(/No .+ is sold in Bengaluru/);
  expect(result.relax_filter).toBe('query');
});

it('keeps a named restaurant hard and explains what it does not sell', async () => {
  rows = [row('Rasmalai'), row('Pav Bhaji', 'other', { ...junction, id: 'other', name: 'Other Shop' })];
  const result = await searchRestaurants(p, { query: 'pav bhaji from Dosa Junction 7' });
  expect(result.restaurants).toEqual([]);
  expect(result.reason).toBe("Dosa Junction 7 doesn't sell pav bhaji.");
  expect((await searchRestaurants(p, { query: 'sushi from Dosa Junction 7' })).restaurants).toEqual([]);
});

it('keeps the named restaurant hard in both fallback stages', async () => {
  rows = [row('Paneer Tikka'), row('Paneer Pizza', 'other', { ...junction, id: 'other', name: 'Other Shop' })];
  for (const query of ['paneer sushi from Dosa Junction 7', 'paneer pizza from Dosa Junction 7']) {
    const result = await searchRestaurants(p, { query });
    expect(result.restaurants.map(entry => entry.restaurant.id)).toEqual(['R007']);
    expect(result.reason).toMatch(/exact match/i);
  }
});

it('does not erase a food word that also occurs in the restaurant name', async () => {
  rows = [row('Rasmalai'), row('Masala Dosa')];
  const result = await searchRestaurants(p, { query: 'two dosas from Dosa Junction 7' });
  expect(result.restaurants[0]?.dishes.map(d => d.name)).toEqual(['Masala Dosa']);
  expect(result.reason).toBeNull();
});

it('ignores a quantity that equals another restaurant number', async () => {
  rows = [row('Rasmalai'), row('Rasmalai', 'other', { ...junction, id: 'R097', name: 'Dosa Junction 97' })];
  const result = await searchRestaurants(p, { query: 'get me 7 rasmalais from Dosa Junction 97' });
  expect(result.restaurants.map(entry => entry.restaurant.id)).toEqual(['R097']);
});

it.each(restaurantData)('preserves the quantity and restaurant number for $name', async r => {
  rows = catalogue.map(entry => ({ ...entry, restaurant: { ...entry.restaurant, is_open: true } }));
  const requested = rows.filter(entry => entry.restaurant.id === r.id).sort((a, b) => b.dish.rating - a.dish.rating || a.dish.id.localeCompare(b.dish.id))[0];
  const result = await searchRestaurants({ ...p, city: requested.restaurant.city }, {
    query: `get me 2 ${requested.dish.name}s from ${r.name} please`,
  });
  expect(result.restaurants[0]?.restaurant.id).toBe(r.id);
  expect(result.restaurants[0].dishes.map(d => d.id)).toContain(requested.dish.id);
  expect(result.reason).toBeNull();
});

it.each(['paneer sushi', 'paneer dosa'])('enforces diet, allergens and closed restaurants in fallback: %s', async query => {
  const safe = row('Paneer Tikka', 'safe');
  const meat = row('Paneer Chicken', 'meat'); meat.dish.veg_type = 'nonveg';
  const allergy = row('Paneer Peanut', 'allergy'); allergy.dish.allergens = ['peanut'];
  const closed = row('Paneer Curry', 'closed', { ...junction, id: 'closed', name: 'Closed Shop', is_open: false });
  const otherCity = row('Paneer Dosa', 'other-city', { ...junction, id: 'other-city', city: 'Mumbai' });
  rows = [safe, meat, allergy, closed, otherCity];
  const result = await searchRestaurants(profile, { query });
  expect(result.restaurants.flatMap(entry => entry.dishes.map(d => d.id))).toEqual(['safe']);
  expect(result.reason).toMatch(/exact match/i);
  expect(result.relax_filter).toBeNull();
});

it('continues enforcing all explicit filters in fallback', async () => {
  rows = [row('Paneer Tikka')];
  expect((await searchRestaurants(p, { query: 'paneer sushi', max_price: 0 })).restaurants).toEqual([]);
  expect((await searchRestaurants(p, { query: 'paneer sushi', exclude_allergens: ['gluten'] })).restaurants).toEqual([]);
  expect((await searchRestaurants(p, { query: 'paneer sushi', max_spice: 0 })).restaurants).toEqual([]);
});

it.each(['paneer sushi', 'paneer dosa'])('explains a closed fallback match without claiming it is not sold: %s', async query => {
  rows = [row('Paneer Tikka', 'closed', { ...junction, is_open: false }),
    row('Dosa', 'elsewhere', { ...junction, city: 'Mumbai' })];
  const closed = await searchRestaurants(p, { query });
  expect(closed.restaurants).toEqual([]);
  expect(closed.relax_filter).toBe('include_closed');
  expect(closed.reason).toMatch(/closed/);
  const browse = await searchRestaurants(p, { query, include_closed: true });
  expect(browse.restaurants[0]?.dishes[0].id).toBe('closed');
  expect(browse.relax_filter).toBeNull();
});

it('offers honest partial chicken matches in Delhi without inventing chicken biryani', async () => {
  rows = catalogue;
  const result = await searchRestaurants({ ...p, city: 'Delhi' }, { query: 'chicken biryani' });
  expect(result.restaurants.length).toBeGreaterThan(0);
  for (const entry of result.restaurants) for (const found of entry.dishes) {
    expect(found.name).toContain('Chicken');
    expect(found.name).not.toContain('Biryani');
  }
  expect(result.reason).toContain("No exact match for 'chicken biryani'");
  expect(result.relax_filter).toBeNull();
});

it('explains price and diet constraints when considering partial matches', async () => {
  rows = catalogue;
  const priced = await searchRestaurants({ ...p, city: 'Delhi' }, { query: 'chicken biryani', max_price: 0 });
  expect(priced.restaurants).toEqual([]);
  expect(priced.reason).toBe('No chicken biryani is sold in Delhi. Ask the user whether to try a different dish.');
  expect(priced.relax_filter).toBe('query');
  const vegetarian = await searchRestaurants({ ...profile, city: 'Hyderabad' }, { query: 'chicken biryani' });
  expect(vegetarian.restaurants.length).toBeGreaterThan(0);
  expect(vegetarian.reason).toBe("Chicken biryani is sold in Hyderabad, but it doesn't fit the user's diet or allergies. Don't relax those. These are partial matches.");
  expect(vegetarian.relax_filter).toBeNull();
  for (const entry of vegetarian.restaurants) for (const found of entry.dishes) {
    expect(found.veg_type).toBe('veg');
    expect(found.allergens).not.toContain('peanut');
  }
});

it.each([
  { max_price: 0 }, { max_total: 0 }, { cuisine: 'Desserts' }, { min_spice: 5 },
  { max_spice: 0 }, { min_rating: 5 }, { max_eta_minutes: 0 },
])('names the caller filter that blocks a sold dish: %j', async filter => {
  rows = [row('Chicken Biryani')];
  const result = await searchRestaurants(p, { query: 'chicken biryani', ...filter });
  const name = Object.keys(filter)[0];
  if (name === 'cuisine') {
    expect(result.restaurants[0]?.dishes[0].name).toBe('Chicken Biryani');
    expect(result.reason).toBe("Ignored cuisine 'Desserts' because it hid chicken biryani.");
    expect(result.relax_filter).toBeNull();
    return;
  }
  expect(result.restaurants).toEqual([]);
  expect(result.reason).toBe(`Chicken biryani is sold in Bengaluru, but ${name} removes it.`);
  expect(result.relax_filter).toBe(name);
});

it.each(['diet', 'allergy', 'both', 'caller diet', 'caller allergy'] as const)('checks %s before suggesting a caller filter', async blocked => {
  rows = [row('Chicken Biryani')]; rows[0].dish.veg_type = 'nonveg';
  const customer: Profile = { ...p, diet: blocked === 'diet' || blocked === 'both' ? 'veg' : 'nonveg', allergens: blocked === 'allergy' || blocked === 'both' ? ['gluten'] : [] };
  const result = await searchRestaurants(customer, {
    query: 'chicken biryani', max_price: 0,
    ...(blocked === 'caller diet' ? { diet: 'veg' } : {}),
    ...(blocked === 'caller allergy' ? { exclude_allergens: ['gluten'] } : {}),
  });
  expect(result.restaurants).toEqual([]);
  expect(result.reason).toBe("Chicken biryani is sold in Bengaluru, but it doesn't fit the user's diet or allergies. Don't relax those.");
  expect(result.relax_filter).toBeNull();
});

it('labels partial matches when price blocks a sold dish', async () => {
  rows = [row('Chicken Biryani'), row('Veg Biryani', 'cheap')]; rows[1].dish.price = 50;
  const result = await searchRestaurants(p, { query: 'chicken biryani', max_price: 100 });
  expect(result.restaurants[0]?.dishes.map(d => d.id)).toEqual(['cheap']);
  expect(result.reason).toBe('Chicken biryani is sold in Bengaluru, but max_price removes it. These are partial matches.');
  expect(result.relax_filter).toBe('max_price');
});

it('names protected food rules and marks the real Hyderabad results as partial', async () => {
  rows = catalogue;
  const result = await searchRestaurants({ ...profile, city: 'Hyderabad' }, { query: 'chicken biryani' });
  expect(result.reason).toBe("Chicken biryani is sold in Hyderabad, but it doesn't fit the user's diet or allergies. Don't relax those. These are partial matches.");
  expect(result.relax_filter).toBeNull();
  expect(result.restaurants.length).toBeGreaterThan(0);
  for (const entry of result.restaurants) for (const found of entry.dishes) {
    expect(found.veg_type).toBe('veg'); expect(found.allergens).not.toContain('peanut');
  }
});

it('does not blame food rules when another exact variant fits them and only price blocks it', async () => {
  rows = [row('Chicken Biryani', 'allergy'), row('Chicken Biryani', 'safe')];
  rows[0].dish.allergens = ['peanut']; rows[1].dish.allergens = [];
  const result = await searchRestaurants({ ...p, allergens: ['peanut'] }, { query: 'chicken biryani', max_price: 0 });
  expect(result.reason).toBe('Chicken biryani is sold in Bengaluru, but max_price removes it.');
  expect(result.relax_filter).toBe('max_price');
});

it('lets Genie retain dishes and a reason without treating the result as empty', async () => {
  const result = await searchRestaurants(p, { query: 'paneer sushi' });
  const state = freshConversation();
  const genie = new TurnTools({ profile: p, state, cart: { ...cart, restaurant: null, items: [], total: 0 },
    mcp: { call: async () => result, definitions: [], close: async () => {} },
    emit: () => {}, guard: async () => {}, text: 'paneer sushi' });
  const output = await genie.call('search_restaurants', { query: 'paneer sushi' });
  expect(output).toMatchObject({ dishes: [expect.objectContaining({ name: 'Paneer Tikka' })], reason: result.reason, alternatives: [] });
  expect(genie.searchFailures).toBe(0);
  expect(genie.nothingFound).toBe(false);
});


it.each(['Dosa', 'Chaat', 'Mysore'])('ignores only cuisine %s when it hides a sold named dish', async cuisine => {
  rows = [row('Mysore Masala Dosa')];
  const result = await searchRestaurants(p, { query: 'Mysore Masala Dosa', cuisine });
  expect(result.restaurants[0]?.dishes.map(d => d.name)).toEqual(['Mysore Masala Dosa']);
  expect(result.reason).toBe(`Ignored cuisine '${cuisine}' because it hid Mysore Masala Dosa.`);
  expect(result.relax_filter).toBeNull();
});

it('ignores a conflicting cuisine for a named restaurant, but keeps cuisine-only searches strict', async () => {
  rows = [row('Masala Dosa')];
  const result = await searchRestaurants(p, { query: 'Dosa Junction 7', cuisine: 'Dosa' });
  expect(result.restaurants[0]?.restaurant.name).toBe('Dosa Junction 7');
  expect(result.reason).toBe("Ignored cuisine 'Dosa' because it hid Dosa Junction 7.");
  expect(result.relax_filter).toBeNull();
  expect((await searchRestaurants(p, { cuisine: 'Dosa' })).restaurants).toEqual([]);
  expect((await searchRestaurants(p, { query: 'South Indian', cuisine: 'Dosa' })).restaurants).toEqual([]);
});

it.each([
  { max_price: 0 }, { max_total: 0 }, { min_spice: 5 }, { max_spice: 0 },
  { min_rating: 5 }, { max_eta_minutes: 0 }, { exclude_allergens: ['gluten'] }, { diet: 'jain' },
])('does not ignore other filters while repairing cuisine: %j', async filter => {
  rows = [row('Mysore Masala Dosa')];
  const result = await searchRestaurants(p, { query: 'Mysore Masala Dosa', cuisine: 'Dosa', ...filter });
  expect(result.restaurants).toEqual([]);
  expect(result.reason).not.toMatch(/^Ignored cuisine/);
});

it('does not repair cuisine across city, closure, profile diet or profile allergy boundaries', async () => {
  rows = [row('Mysore Masala Dosa')];
  for (const customer of [{ ...p, city: 'Delhi' as const }, { ...p, allergens: ['gluten' as const] }, { ...p, diet: 'jain' as const }]) {
    expect((await searchRestaurants(customer, { query: 'Mysore Masala Dosa', cuisine: 'Dosa' })).restaurants).toEqual([]);
  }
  rows[0].restaurant = { ...junction, is_open: false };
  expect((await searchRestaurants(p, { query: 'Mysore Masala Dosa', cuisine: 'Dosa' })).restaurants).toEqual([]);
});
