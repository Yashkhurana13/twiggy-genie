import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { readCatalogue, searchRestaurants } from '@/core/catalogue';
import { DishOut, RestaurantOut } from '@/core/schemas';
import { db } from '@/db/client';
import { dish, restaurant, profile } from '../components/fixtures';
import restaurantData from '../../data/restaurants.json';
import dishData from '../../data/dishes.json';

type Row = Awaited<ReturnType<typeof readCatalogue>>[number];
const p = { ...profile, diet: 'nonveg' as const, allergens: [] };
const junction = { ...restaurant, id: 'R007', name: 'Dosa Junction 7', lat: p.lat, lng: p.lng };
function row(name: string, id = name, r = junction): Row {
  return { dish: { ...dish, id, name, restaurant_id: r.id }, restaurant: r };
}
let rows: Row[];

beforeEach(() => {
  rows = [row('Rasmalai (Large)'), row('Rasmalai (Combo)'), row('Masala Dosa'), row('Onion Pakora'),
    row('Paneer Biryani'), row('Gulab Jamun'), row('Onion Dosa')];
  // Replace only the database read; exercise parsing, safety, ranking and output directly.
  vi.spyOn(db, 'select').mockReturnValue({
    from: () => ({ innerJoin: () => ({ where: () => ({ orderBy: async () => rows.map(entry => ({
      ...entry, dish: { ...entry.dish, extra_allergens: [] },
    })) }) }) }),
  } as unknown as ReturnType<typeof db.select>);
});
afterEach(() => vi.restoreAllMocks());

it.each([
  ['desserts', 'Bengaluru', /rasmalai|gulab jamun|custard|brownie|chikki/i],
  ['sweets', 'Bengaluru', /rasmalai|gulab jamun|custard|brownie|chikki/i],
  ['meetha', 'Bengaluru', /rasmalai|gulab jamun|custard|brownie|chikki/i],
  ['chaat', 'Bengaluru', /pani puri|bhel puri|sprouts chaat/i],
  ['snacks', 'Bengaluru', /vada|pav|samosa|dabeli|puri|chaat/i],
  ['salad', 'Mumbai', /salad/i], ['rolls', 'Delhi', /kathi roll/i],
  ['biryani', 'Hyderabad', /biryani/i], ['thali', 'Mumbai', /thali/i],
  ['noodles', 'Bengaluru', /noodles/i], ['rice', 'Bengaluru', /rice/i],
  ['starters', 'Bengaluru', /manchurian|chilli paneer|medu vada|fish fry/i],
  ['breakfast', 'Bengaluru', /dosa|idli|upma|medu vada|aloo paratha/i],
] as const)('finds actual %s dishes in %s', async (query, city, match) => {
  rows = dishData.map(d => {
    const r = restaurantData.find(r => r.id === d.restaurant_id)!;
    return { dish: DishOut.parse(d), restaurant: { ...r, ...RestaurantOut.parse({ ...r, summary: '', deliverable: true }), is_open: true } };
  });
  const result = await searchRestaurants({ ...p, city }, { query });
  const found = result.restaurants.flatMap(r => r.dishes);
  expect(found.length).toBeGreaterThan(0); expect(found.every(d => match.test(d.name))).toBe(true);
  expect(result.reason).toBeNull();
});
it.each(['salad', 'drinks', 'rolls'])('does not invent vegetarian %s in Bengaluru', async query => {
  rows = dishData.map(d => {
    const r = restaurantData.find(r => r.id === d.restaurant_id)!;
    return { dish: DishOut.parse(d), restaurant: { ...r, ...RestaurantOut.parse({ ...r, summary: '', deliverable: true }), is_open: true } };
  });
  const result = await searchRestaurants({ ...profile, allergens: [] }, { query });
  expect(result.restaurants).toEqual([]); expect(result.reason).toBeTruthy();
});

it.each('office party home house team family friends kids guests tonight today now ghar daftar dosto'.split(' '))(
  'ignores occasion or people word %s without claiming an exact food is missing', async word => {
    const result = await searchRestaurants(p, { query: `order 10 paneer biryanis for the ${word}` });
    expect(result.restaurants[0]?.dishes.map(d => d.name)).toEqual(['Paneer Biryani']);
    expect(result.reason).toBeNull();
  },
);

it('omits occasion words from a genuinely unavailable dish explanation in Pune', async () => {
  rows = [row('Masala Dosa', 'dosa', { ...junction, city: 'Pune' })];
  const result = await searchRestaurants({ ...p, city: 'Pune' }, { query: 'order 10 paneer biryanis for the office' });
  expect(result.restaurants).toEqual([]);
  expect(result.reason).toBe('No paneer biryanis is sold in Pune. Ask the user whether to try a different dish.');
});

it.each(['Spice House 7', 'Family Kitchen', 'Office Party', 'Team Home', 'Friends and Kids', 'Ghar Daftar Dosto'])('keeps occasion words in a matched restaurant name: %s', async name => {
  rows = [row('Paneer Biryani', 'named', { ...junction, name }), row('Paneer Biryani', 'other', { ...junction, id: 'other', name: 'Other Shop', rating: 5 })];
  const result = await searchRestaurants(p, { query: `order 10 paneer biryanis from ${name}` });
  expect(result.restaurants.map(entry => entry.restaurant.name)).toEqual([name]);
  expect(result.reason).toBeNull();
});

it.each(['House Biryani', 'Family Biryani', 'Party Paneer', 'Home Dosa'])('keeps occasion words in a matched dish name: %s', async name => {
  rows = [row(name), row('Unrelated Dish')];
  const result = await searchRestaurants(p, { query: `order 10 ${name}` });
  expect(result.restaurants[0]?.dishes.map(d => d.name)).toEqual([name]);
  expect(result.reason).toBeNull();
});

it.each([
  'Rasmalai Dosa Junction 7', 'Dosa Junction 7 Rasmalai', 'dosa junction-7 rasmalai',
  'Rasmalai from Dosa Junction 7', 'Rasmalai at Dosa Junction 7',
  'order rasmalai from the dosa junction 7', 'Dosa Junction 7 se rasmalai',
  'rasmalai (large) at Dosa Junction 7', "Dosa Junction 7's rasmalai", 'Dosa Junction 7’s rasmalai',
])('finds the requested dessert and restaurant directly: %s', async (query) => {
  const result = await searchRestaurants(p, { query });
  expect(result.restaurants[0]?.restaurant.id).toBe('R007');
  expect(result.restaurants[0].dishes.length).toBeGreaterThan(0);
  for (const found of result.restaurants[0].dishes) expect(found.name).toContain('Rasmalai');
  if (query.includes('(large)')) expect(result.restaurants[0].dishes.map(d => d.name)).toEqual(['Rasmalai (Large)']);
});

it.each('from at in the a an of for by near me some any please want order get dish dishes food restaurant place meal option options se ka ki ke wala wali mein chahiye से का की के वाला वाली में'.split(' '))(
  'ignores the joining word %s between a dish and restaurant', async (word) => {
    const result = await searchRestaurants(p, { query: `rasmalai ${word} Dosa Junction 7` });
    expect(result.restaurants[0]?.restaurant.id).toBe('R007');
    expect(result.restaurants[0].dishes.every(d => d.name.startsWith('Rasmalai'))).toBe(true);
  },
);

it.each([
  ['ras malai', 'Rasmalai'], ['biriyani', 'Biryani'], ['briyani', 'Biryani'],
  ['panner', 'Paneer'], ['gulabjamun', 'Gulab Jamun'], ['dosas', 'Dosa'],
  ['ras malai from Dosa Junction 7', 'Rasmalai'], ['panner biriyani', 'Paneer Biryani'],
])('recognizes the bounded spelling variant %s', async (query, name) => {
  const result = await searchRestaurants(p, { query });
  expect(result.restaurants.length).toBeGreaterThan(0);
  for (const entry of result.restaurants) for (const found of entry.dishes) expect(found.name).toContain(name);
});

it('also matches a split catalogue name with joined user spelling', async () => {
  rows = [row('Ras Malai'), row('Gulabjamun')];
  expect((await searchRestaurants(p, { query: 'rasmalai' })).restaurants[0]?.dishes[0].name).toBe('Ras Malai');
  expect((await searchRestaurants(p, { query: 'gulab jamun' })).restaurants[0]?.dishes[0].name).toBe('Gulabjamun');
});

it.each(['rasmali', 'sushi', 'ras ma lai', 'pan e er'])('keeps unknown spellings and three-word joins out: %s', async (query) => {
  expect((await searchRestaurants(p, { query })).restaurants).toEqual([]);
});

it.each(['dosa without onion', 'dosa with no onion', 'dosa no onion', 'dosa without onion from Dosa Junction 7'])('does not search positively for excluded ingredients: %s', async (query) => {
  const result = await searchRestaurants(p, { query });
  expect(result.restaurants.length).toBeGreaterThan(0);
  const names = result.restaurants.flatMap(entry => entry.dishes.map(d => d.name));
  expect(names).toContain('Masala Dosa');
  expect(names).not.toContain('Onion Pakora');
});

it('keeps positive with ingredients and profile allergens enforced', async () => {
  expect((await searchRestaurants(p, { query: 'dosa with onion' })).restaurants[0]?.dishes.map(d => d.name)).toEqual(['Onion Dosa']);
  rows = [row('Masala Dosa'), { ...row('Peanut Dosa'), dish: { ...row('Peanut Dosa').dish, allergens: ['peanut'] } }];
  const result = await searchRestaurants(profile, { query: 'dosa without onion' });
  expect(result.restaurants[0]?.dishes.map(d => d.name)).toEqual(['Masala Dosa']);
});

it.each(['without', 'no', 'bina', 'बिना'])('excludes named egg dishes, egg types and egg allergens after %s', async marker => {
  rows = [row('Veg Biryani', 'safe'), row('Egg Biryani (Regular)', 'named'),
    row('Special Biryani', 'type'), row('House Biryani', 'allergen'), row('Eggplant Biryani', 'word-boundary')];
  rows[2].dish.veg_type = 'egg';
  rows[3].dish.allergens = ['egg'];
  const result = await searchRestaurants(p, { query: `biryani ${marker} egg` });
  expect(result.restaurants.flatMap(entry => entry.dishes.map(d => d.id))).toEqual(['safe', 'word-boundary']);
  expect(result.profile_rules).toEqual({ diet: 'nonveg', allergens: [] });
  expect(result.rules.allergens).toEqual([]);
  expect(p.allergens).toEqual([]);
});

it.each([
  ['peanut', 'peanut'], ['peanuts', 'peanut'], ['milk', 'dairy'], ['gluten', 'gluten'],
  ['soy', 'soy'], ['fish', 'fish'], ['shellfish', 'shellfish'], ['cashew', 'tree_nut'], ['अंडा', 'egg'],
] as const)('excludes the known allergen word %s even without it in the dish name', async (word, allergen) => {
  rows = [row('Plain Biryani', 'safe'), row('Special Biryani', 'blocked')];
  rows[0].dish.allergens = []; rows[1].dish.allergens = [allergen];
  const result = await searchRestaurants(p, { query: `biryani without ${word}` });
  expect(result.restaurants.flatMap(entry => entry.dishes.map(d => d.id))).toEqual(['safe']);
  expect(result.rules.allergens).toEqual([]);
});

it('ignores unknown exclusions but enforces known name exclusions through fallback and safety filters', async () => {
  rows = [row('Veg Biryani', 'safe'), row('Chicken Biryani', 'excluded'), row('Veg Biryani', 'meat'),
    row('Veg Biryani', 'allergy'), row('Veg Biryani', 'closed', { ...junction, id: 'closed', is_open: false })];
  rows[2].dish.veg_type = 'nonveg'; rows[3].dish.allergens = ['peanut'];
  expect(await searchRestaurants(profile, { query: 'biryani without onion' })).toEqual(await searchRestaurants(profile, { query: 'biryani' }));
  const result = await searchRestaurants(profile, { query: 'biryani sushi without chicken' });
  expect(result.restaurants.flatMap(entry => entry.dishes.map(d => d.id))).toEqual(['safe']);
  expect(result.reason).toMatch(/No exact match/);
});

it('returns an explicit exclusion reason when every matching dish is excluded', async () => {
  rows = [row('Egg Biryani (Regular)'), row('Masala Dosa')];
  const result = await searchRestaurants(p, { query: 'biryani without egg' });
  expect(result.restaurants).toEqual([]);
  expect(result.reason).toMatch(/No matching dishes.*exclud.*egg/i);
});

it('retains a number after an unknown name instead of treating it as a quantity', async () => {
  const result = await searchRestaurants(p, { query: 'Order from Spice House 7' });
  expect(result.restaurants).toEqual([]);
  expect(result.reason).toBe('No Spice House 7 is sold in Bengaluru. Ask the user whether to try a different dish.');
});

it.each(['The Place', 'Food for Me', 'House of Dosa', 'से में'])('retains joining words in the restaurant name %s', async (name) => {
  rows = [row('Rasmalai', 'named', { ...junction, name }), row('Rasmalai', 'other', { ...junction, id: 'other', name: 'Other Shop', rating: 5 })];
  const result = await searchRestaurants(p, { query: `Rasmalai from ${name}` });
  expect(result.restaurants.map(entry => entry.restaurant.id)).toEqual(['R007']);
});

it.each(['Dish of the Day', 'Meal for Me', 'Food Option', 'Dosa वाला'])('retains joining words in the dish name %s', async (name) => {
  rows = [row(name), row('Unrelated Dish')];
  expect((await searchRestaurants(p, { query: `${name} from Dosa Junction 7` })).restaurants[0]?.dishes.map(d => d.name)).toEqual([name]);
});

it.each(['ras malai', 'sushis', 'panner biriyani'])('uses original food words in unavailable messages: %s', async (query) => {
  rows = [];
  const result = await searchRestaurants(p, { query: `please order some ${query} for me` });
  expect(result.reason).toContain(`No ${query} is sold in Bengaluru.`);
});

it.each([
  'please order something nice', 'halka khana kuch chahiye jaldi sasta accha',
  'food dish dishes meal something some good best nice tasty light lunch dinner breakfast snack order please for me a the with and in under near delivery',
])('preserves existing generic-only queries: %s', async (query) => {
  expect(await searchRestaurants(p, { query })).toEqual(await searchRestaurants(p, {}));
});

it.each(['Spice House 7', 'Junction 7', 'Dosa Junction 7 97'])('keeps incorrect restaurant names out: %s', async (query) => {
  expect((await searchRestaurants(p, { query })).restaurants).toEqual([]);
});

it.each(restaurantData)('ranks a dish from $name first among all restaurants in its city', async (r) => {
  const city = RestaurantOut.parse({ ...r, summary: '', deliverable: true }).city;
  // Open each fixture restaurant to exercise all 120 names, including the nine currently closed.
  rows = dishData.filter(d => restaurantData.some(other => other.id === d.restaurant_id && other.city === city)).map(d => {
    const owner = restaurantData.find(other => other.id === d.restaurant_id)!;
    return { dish: DishOut.parse(d), restaurant: { ...owner, city, is_open: true } };
  });
  const requested = dishData.filter(d => d.restaurant_id === r.id).sort((a, b) => b.rating - a.rating || a.id.localeCompare(b.id))[0];
  const result = await searchRestaurants({ ...p, city, lat: r.lat, lng: r.lng }, { query: `${requested.name} from ${r.name}` });
  expect(result.restaurants[0]?.restaurant.id).toBe(r.id);
  expect(result.restaurants[0].dishes.map(d => d.id)).toContain(requested.id);
});

it('continues to explain closed restaurants and enforce explicit filters', async () => {
  rows = [row('Rasmalai')];
  rows[0].restaurant = { ...junction, is_open: false };
  expect((await searchRestaurants(p, { query: 'rasmalai from Dosa Junction 7' })).relax_filter).toBe('include_closed');
  expect((await searchRestaurants(p, { query: 'rasmalai from Dosa Junction 7', include_closed: true })).restaurants).toHaveLength(1);
  rows[0].restaurant = junction;
  expect((await searchRestaurants(p, { query: 'rasmalai from Dosa Junction 7', max_price: 0 })).relax_filter).toBe('max_price');
});
