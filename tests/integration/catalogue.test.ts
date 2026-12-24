import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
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

it('explains unavailable chicken biryani in Delhi without matching mutton', async () => {
  const p = { ...await profile('Delhi'), diet: 'nonveg' as const, allergens: [] };
  const result = await searchRestaurants(p, { query: 'chicken biryani' });
  expect(result.restaurants).toEqual([]);
  expect(result.reason).toBeTruthy();
  expect(result.relax_filter).toBe('query');
  expect(result.profile_rules.diet).toBe('nonveg');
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
