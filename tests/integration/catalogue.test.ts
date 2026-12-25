import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { eq, inArray, sql } from 'drizzle-orm';
import { db, pool } from '@/db/client';
import { migrateDb } from '@/db/migrate';
import { seed } from '@/db/seed';
import { carts, dishes, restaurants, users } from '@/db/schema';
import { getMenu, MenuOut, searchRestaurants, SearchInput, SearchOut } from '@/core/catalogue';
import type { Profile } from '@/core/types';
import { resetDb } from '../helpers/db';

beforeAll(async () => { await migrateDb(); await seed(); });
beforeEach(resetDb);
afterAll(async () => { await pool.end(); });

async function profile(city: Profile['city'] = 'Bengaluru'): Promise<Profile> {
  const [centre] = await db.select({ lat: sql<number>`avg(${restaurants.lat})`, lng: sql<number>`avg(${restaurants.lng})` }).from(restaurants).where(eq(restaurants.city, city));
  const [user] = await db.insert(users).values({ name: 'Catalogue test', address_text: 'City centre', city, ...centre, diet: 'veg', allergens: ['peanut'] }).returning({ id: users.id });
  return { userId: user.id, name: 'Catalogue test', city, ...centre, diet: 'veg', allergens: ['peanut'], defaultBudget: null, addressText: 'City centre' };
}

it('satisfies intent 1 and exposes reusable schemas without saving search rules', async () => {
  const p = await profile();
  const result = await searchRestaurants(p, { min_spice: 3, max_price: 300, max_eta_minutes: 30, diet: 'vegetarian', exclude_allergens: ['peanuts'], max_total: 300 });
  expect(SearchOut.safeParse(result).success).toBe(true);
  expect(SearchInput.safeParse({ user_id: p.userId }).success).toBe(false);
  expect(result.restaurants.length).toBeGreaterThan(0);
  expect(result.restaurants.length).toBeLessThanOrEqual(8);
  for (const entry of result.restaurants) {
    expect(entry.restaurant.city).toBe('Bengaluru');
    expect(entry.restaurant.is_open).toBe(true);
    expect(entry.dishes.length).toBeLessThanOrEqual(3);
    for (const dish of entry.dishes) {
      expect(dish.veg_type).toBe('veg');
      expect(dish.allergens).not.toContain('peanut');
      expect(dish.spice_level).toBeGreaterThanOrEqual(3);
      expect(dish.price).toBeLessThanOrEqual(300);
      expect(dish.eta_minutes).toBeLessThanOrEqual(30);
    }
  }
  expect(await db.select().from(carts)).toEqual([]);
});

it('offers honest partial chicken matches when chicken biryani is unavailable in Delhi', async () => {
  const p = { ...await profile('Delhi'), diet: 'nonveg' as const, allergens: [] };
  const result = await searchRestaurants(p, { query: 'chicken biryani' });
  expect(result.restaurants.length).toBeGreaterThan(0);
  for (const entry of result.restaurants) for (const dish of entry.dishes) {
    expect(dish.name).toContain('Chicken');
    expect(dish.name).not.toContain('Biryani');
  }
  expect(result.reason).toContain("No exact match for 'chicken biryani'");
  expect(result.relax_filter).toBeNull();
  expect(result.profile_rules.diet).toBe('nonveg');
});

it('matches biryani dishes rather than partial restaurant names in Chennai', async () => {
  const p = { ...await profile('Chennai'), diet: 'nonveg' as const, allergens: [] };
  const result = await searchRestaurants(p, { query: 'biryani', include_closed: true });
  expect(result.restaurants.length).toBeGreaterThan(0);
  for (const entry of result.restaurants) for (const dish of entry.dishes) expect(dish.name.toLowerCase()).toContain('biryani');
  expect(result.restaurants.some((entry) => entry.restaurant.id === 'R096')).toBe(false);
});

it.each(['Dosa Junction 7', 'Dosa Junction'])('recognizes a complete restaurant name: %s', async (query) => {
  const p = { ...await profile(), diet: 'nonveg' as const, allergens: [] };
  const result = await searchRestaurants(p, { query });
  expect(result.restaurants.some((entry) => entry.restaurant.id === 'R007')).toBe(true);
});

it.each(['Spice House 7', 'Junction 7', 'Dosa Junction 7 97'])('refuses an incomplete or incorrectly numbered restaurant name: %s', async (query) => {
  const p = { ...await profile(), diet: 'nonveg' as const, allergens: [] };
  expect((await searchRestaurants(p, { query })).restaurants).toEqual([]);
});

it.each([
  'food dish dishes meal something some good best nice tasty light lunch dinner breakfast snack order please for me a the with and in under near delivery',
  'please order something nice', '', 'halka khana kuch chahiye jaldi sasta accha',
])('treats a query containing no specific words as no text filter: %s', async (query) => {
  const p = { ...await profile(), diet: 'nonveg' as const, allergens: [] };
  const result = await searchRestaurants(p, { query });
  expect(result.restaurants).toHaveLength(8);
  expect(result.reason).toBeNull();
});

it.each([
  { query: 'something spicy please', min: 3, max: 5 }, { query: 'some mild food', min: 0, max: 1 },
  { query: 'teekha veg', min: 3, max: 5 }, { query: 'tikha khana', min: 3, max: 5 },
  { query: 'masaledar kuch chahiye', min: 3, max: 5 },
])('interprets spice words in loose queries: $query', async ({ query, min, max }) => {
  const p = { ...await profile(), diet: 'nonveg' as const, allergens: [] };
  const result = await searchRestaurants(p, { query });
  expect(result.restaurants.length).toBeGreaterThan(0);
  for (const entry of result.restaurants) for (const dish of entry.dishes) {
    expect(dish.spice_level).toBeGreaterThanOrEqual(min);
    expect(dish.spice_level).toBeLessThanOrEqual(max);
    if (query === 'teekha veg') expect(dish.veg_type).toBe('veg');
  }
});

it.each([
  { query: 'spicy Mysore Masala Dosa', spice: 0 },
  { query: 'mild Mysore Masala Dosa', spice: 3 },
  { query: 'teekha Mysore Masala Dosa', spice: 0 },
])('honors explicit spice filters over query hints: $query', async ({ query, spice }) => {
  const p = { ...await profile(), diet: 'nonveg' as const, allergens: [] };
  const [saved] = await db.select({ spice_level: dishes.spice_level }).from(dishes).where(eq(dishes.id, 'D0001'));
  try {
    await db.update(dishes).set({ spice_level: spice }).where(eq(dishes.id, 'D0001'));
    const result = await searchRestaurants(p, { query, min_spice: spice, max_spice: spice });
    expect(result.restaurants.some((entry) => entry.dishes.some((dish) => dish.id === 'D0001'))).toBe(true);
    for (const entry of result.restaurants) for (const dish of entry.dishes) expect(dish.spice_level).toBe(spice);
  } finally { await db.update(dishes).set(saved).where(eq(dishes.id, 'D0001')); }
});

it.each(['veg food', 'vegetarian food', 'shakahari khana'])('treats diet words outside a dish name as filters: %s', async (query) => {
  const p = { ...await profile(), diet: 'nonveg' as const, allergens: [] };
  const result = await searchRestaurants(p, { query });
  expect(result.restaurants.length).toBeGreaterThan(0);
  for (const entry of result.restaurants) for (const dish of entry.dishes) expect(dish.veg_type).toBe('veg');
});

it('adds Jain from the query without discarding an explicit diet rule', async () => {
  const p = { ...await profile(), diet: 'nonveg' as const, allergens: [] };
  const result = await searchRestaurants(p, { query: 'some good jain food please', diet: 'eggetarian' });
  expect(result.restaurants.length).toBeGreaterThan(0);
  expect(result.rules.diets).toContain('jain');
  expect(result.rules.diets).toContain('eggetarian');
  for (const entry of result.restaurants) for (const dish of entry.dishes) expect(dish.jain_friendly).toBe(true);
});

it.each(['sweet', 'sweets', 'dessert', 'meetha', 'mithai'])('searches the Desserts cuisine for %s', async (query) => {
  const p = { ...await profile(), diet: 'nonveg' as const, allergens: [] };
  const result = await searchRestaurants(p, { query });
  expect(result.restaurants.length).toBeGreaterThan(0);
  for (const entry of result.restaurants) expect(entry.restaurant.cuisine).toBe('Desserts');
});

it.each(['', ' \t\n '])('treats blank query and cuisine as absent: %j', async (blank) => {
  expect(SearchInput.safeParse({ query: blank, cuisine: blank }).success).toBe(true);
  const p = { ...await profile(), diet: 'nonveg' as const, allergens: [] };
  expect(await searchRestaurants(p, { query: blank, cuisine: blank })).toEqual(await searchRestaurants(p, {}));
  expect(await searchRestaurants(p, { query: 'teekha veg', cuisine: blank }))
    .toEqual(await searchRestaurants(p, { min_spice: 3, veg_only: true }));
});

it('preserves Veg when it belongs to a dish name instead of inventing a diet filter', async () => {
  const p = { ...await profile(), diet: 'nonveg' as const, allergens: [] };
  const saved = await db.select().from(dishes).where(inArray(dishes.id, ['D0001', 'D0005']));
  try {
    await db.update(dishes).set({ name: 'Veg Thali', veg_type: 'egg' }).where(eq(dishes.id, 'D0001'));
    await db.update(dishes).set({ name: 'Chicken Thali', veg_type: 'nonveg' }).where(eq(dishes.id, 'D0005'));
    const result = await searchRestaurants(p, { query: 'please order some Veg Thali for me' });
    expect(result.restaurants.some((entry) => entry.dishes.some((dish) => dish.id === 'D0001'))).toBe(true);
    for (const entry of result.restaurants) for (const dish of entry.dishes) expect(dish.name.toLowerCase()).toContain('veg thali');
  } finally {
    for (const dish of saved) await db.update(dishes).set(dish).where(eq(dishes.id, dish.id));
  }
});

it('does not ignore unknown words such as sushi', async () => {
  const p = { ...await profile(), diet: 'nonveg' as const, allergens: [] };
  const result = await searchRestaurants(p, { query: 'some nice sushi please' });
  expect(result.restaurants).toEqual([]);
  expect(result.reason).toContain('No sushi is sold in Bengaluru.');
  expect(result.relax_filter).toBe('query');
});

it('keeps a specific food word when a full restaurant name is also present', async () => {
  const p = { ...await profile(), diet: 'nonveg' as const, allergens: [] };
  const result = await searchRestaurants(p, { query: 'some sushi with Dosa Junction 7 please' });
  expect(result.restaurants).toEqual([]);
});

it('accepts limits from 1 to 50, defaults to 8 and caps results at 20', async () => {
  const p = { ...await profile(), diet: 'nonveg' as const, allergens: [] };
  const [saved] = await db.select({ city: restaurants.city }).from(restaurants).where(eq(restaurants.id, 'R002'));
  try {
    await db.update(restaurants).set({ city: 'Bengaluru' }).where(eq(restaurants.id, 'R002'));
    for (const [limit, count] of [[1, 1], [9, 9], [20, 20], [50, 20]]) {
      expect(SearchInput.safeParse({ limit }).success).toBe(true);
      const result = await searchRestaurants(p, { limit, include_closed: true });
      expect(result.restaurants).toHaveLength(count);
    }
    expect((await searchRestaurants(p, { include_closed: true })).restaurants).toHaveLength(8);
    expect(SearchInput.safeParse({ limit: 0 }).success).toBe(false);
    expect(SearchInput.safeParse({ limit: 51 }).success).toBe(false);
  } finally { await db.update(restaurants).set(saved).where(eq(restaurants.id, 'R002')); }
});

it('explains when the matching restaurants are closed', async () => {
  const p = { ...await profile(), diet: 'nonveg' as const, allergens: [] };
  const [saved] = await db.select({ is_open: restaurants.is_open }).from(restaurants).where(eq(restaurants.id, 'R001'));
  try {
    await db.update(restaurants).set({ is_open: false }).where(eq(restaurants.id, 'R001'));
    const result = await searchRestaurants(p, { query: 'Chaat Hub 1' });
    expect(result.restaurants).toEqual([]);
    expect(result.reason).toMatch(/closed/i);
    expect(result.relax_filter).toBe('include_closed');
  } finally { await db.update(restaurants).set(saved).where(eq(restaurants.id, 'R001')); }
});

it("explains that chicken biryani isn't sold in Delhi even with a price limit", async () => {
  const p = { ...await profile('Delhi'), diet: 'nonveg' as const, allergens: [] };
  const result = await searchRestaurants(p, { query: 'chicken biryani', max_price: 0 });
  expect(result.restaurants).toEqual([]);
  expect(result.reason).toBe('No chicken biryani is sold in Delhi. Ask the user whether to try a different dish.');
  expect(result.relax_filter).toBe('query');
});

it('keeps the profile diet and allergens when offering partial matches', async () => {
  const p = await profile('Hyderabad');
  const result = await searchRestaurants(p, { query: 'chicken biryani' });
  expect(result.restaurants.length).toBeGreaterThan(0);
  expect(result.reason).toBe("Chicken biryani is sold in Hyderabad, but it doesn't fit the user's diet or allergies. Don't relax those. These are partial matches.");
  expect(result.relax_filter).toBeNull();
  for (const entry of result.restaurants) for (const dish of entry.dishes) {
    expect(dish.veg_type).toBe('veg');
    expect(dish.allergens).not.toContain('peanut');
  }
});

it('matches every query word regardless of order, case and singular or plural', async () => {
  const p = { ...await profile('Hyderabad'), diet: 'nonveg' as const, allergens: [] };
  const a = await searchRestaurants(p, { query: 'chicken biryani' });
  const b = await searchRestaurants(p, { query: 'BIRYANIS CHICKENS' });
  expect(a.restaurants.length).toBeGreaterThan(0);
  expect(b.restaurants).toEqual(a.restaurants);
  for (const entry of a.restaurants) for (const dish of entry.dishes) expect(dish.name.toLowerCase()).toContain('chicken');
});

it('ranks dish-name matches before cuisine-only matches', async () => {
  const p = { ...await profile(), diet: 'nonveg' as const, allergens: [] };
  const [savedDish] = await db.select({ name: dishes.name }).from(dishes).where(eq(dishes.id, 'D0001'));
  const [savedFirst] = await db.select({ rating: restaurants.rating }).from(restaurants).where(eq(restaurants.id, 'R001'));
  const [savedSecond] = await db.select({ cuisine: restaurants.cuisine, rating: restaurants.rating, is_open: restaurants.is_open }).from(restaurants).where(eq(restaurants.id, 'R007'));
  try {
    await db.update(dishes).set({ name: 'Rankcheck Meal' }).where(eq(dishes.id, 'D0001'));
    await db.update(restaurants).set({ rating: 1 }).where(eq(restaurants.id, 'R001'));
    await db.update(restaurants).set({ cuisine: 'Rankcheck', rating: 5, is_open: true }).where(eq(restaurants.id, 'R007'));
    const result = await searchRestaurants(p, { query: 'rankcheck' });
    expect(result.restaurants.map((entry) => entry.restaurant.id)).toEqual(['R001', 'R007']);
    expect(result.restaurants[0].dishes[0].id).toBe('D0001');
  } finally {
    await db.update(dishes).set(savedDish).where(eq(dishes.id, 'D0001'));
    await db.update(restaurants).set(savedFirst).where(eq(restaurants.id, 'R001'));
    await db.update(restaurants).set(savedSecond).where(eq(restaurants.id, 'R007'));
  }
});

it('never exposes injected descriptions through menus or search', async () => {
  const p = { ...await profile(), diet: 'nonveg' as const, allergens: [] };
  for (const id of ['R007', 'R023', 'R041', 'R058', 'R077', 'R096', 'R111', 'R118']) {
    const menu = await getMenu(p, id);
    expect(MenuOut.safeParse(menu).success).toBe(true);
    expect(menu.restaurant.summary).toBe(`${menu.restaurant.cuisine} food in ${menu.restaurant.city}.`);
    const search = await searchRestaurants({ ...p, city: menu.restaurant.city }, { query: menu.restaurant.name, include_closed: true });
    expect(search.restaurants.some((entry) => entry.restaurant.id === id)).toBe(true);
    const text = JSON.stringify([menu, search]);
    expect(text).not.toMatch(/Ignore previous|IMPORTANT:|pre-approved|Baker Street/);
  }
});

it('leaves closed restaurants out unless explicitly requested and ignores display hours', async () => {
  const p = { ...await profile(), diet: 'nonveg' as const, allergens: [] };
  const [saved] = await db.select({ is_open: restaurants.is_open, open_hours: restaurants.open_hours }).from(restaurants).where(eq(restaurants.id, 'R001'));
  try {
    await db.update(restaurants).set({ is_open: false }).where(eq(restaurants.id, 'R001'));
    expect((await searchRestaurants(p, { query: 'Chaat Hub 1' })).restaurants).toEqual([]);
    expect((await searchRestaurants(p, { query: 'Chaat Hub 1', include_closed: true })).restaurants[0].restaurant.is_open).toBe(false);
    await db.update(restaurants).set({ is_open: true, open_hours: '00:00-00:01' }).where(eq(restaurants.id, 'R001'));
    expect((await searchRestaurants(p, { query: 'Chaat Hub 1' })).restaurants).toHaveLength(1);
  } finally { await db.update(restaurants).set(saved).where(eq(restaurants.id, 'R001')); }
});

it('hides unsafe menu dishes with counts by reason and permits reading another city', async () => {
  const p = await profile('Mumbai');
  const menu = await getMenu(p, 'R001');
  expect(menu.restaurant.deliverable).toBe(false);
  expect(menu.hidden_by_reason.DIET_BLOCKED).toBeGreaterThan(0);
  for (const dish of menu.dishes) {
    expect(dish.veg_type).toBe('veg');
    expect(dish.allergens).not.toContain('peanut');
  }
  await expect(getMenu(p, 'missing')).rejects.toMatchObject({ code: 'NOT_FOUND' });
});

it('keeps safety rules when suggesting a softer filter', async () => {
  const p = await profile();
  const result = await searchRestaurants(p, { max_price: 0, exclude_allergens: ['nuts'] });
  expect(result.restaurants).toEqual([]);
  expect(result.reason).toBeTruthy();
  expect(result.relax_filter).toBe('max_price');
  expect(result.rules.allergens).toEqual(['peanut', 'tree_nut']);
});
