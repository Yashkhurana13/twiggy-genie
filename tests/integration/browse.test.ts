import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { eq, inArray, sql } from 'drizzle-orm';
import { db, pool } from '@/db/client';
import { migrateDb } from '@/db/migrate';
import { seed } from '@/db/seed';
import { restaurants, dishes } from '@/db/schema';
import { browseMenu, browseRestaurants } from '@/core/browse';
import { getMenu, searchRestaurants } from '@/core/catalogue';
import { BrowseOut, BrowseMenuOut } from '@/core/schemas';
import type { Profile } from '@/core/types';
import { resetDb } from '../helpers/db';

beforeAll(async () => { await migrateDb(); await seed(); });
beforeEach(resetDb);
afterAll(async () => { await pool.end(); });

async function profile(diet: Profile['diet'] = 'veg'): Promise<Profile> {
  const [centre] = await db.select({ lat: sql<number>`avg(${restaurants.lat})::float8`, lng: sql<number>`avg(${restaurants.lng})::float8` }).from(restaurants).where(eq(restaurants.city, 'Bengaluru'));
  return { userId: 'not-persisted', name: 'Browse test', city: 'Bengaluru', ...centre, diet, allergens: diet === 'veg' ? ['peanut'] : [], defaultBudget: null, addressText: 'Centre' };
}
const ids = (out: Awaited<ReturnType<typeof browseRestaurants>>) => out.restaurants.map(entry => entry.restaurant.id);

it('lists the whole city without the search cap, open first, then rating and id', async () => {
  const [template] = await db.select().from(restaurants).where(eq(restaurants.id, 'R001'));
  const [dish] = await db.select().from(dishes).where(eq(dishes.restaurant_id, 'R001'));
  const extra = Array.from({ length: 5 }, (_, i) => ({ ...template, id: `browse-extra-${i}`, rating: 4, is_open: i % 2 === 0 }));
  try {
    await db.insert(restaurants).values(extra);
    await db.insert(dishes).values(extra.map(r => ({ ...dish, id: `dish-${r.id}`, restaurant_id: r.id })));
    const rows = await db.select().from(restaurants).where(eq(restaurants.city, 'Bengaluru'));
    const result = BrowseOut.parse(await browseRestaurants(null, {}));
    expect(result.signed_in).toBe(false);
    expect(result.city).toBe('Bengaluru');
    expect(result.restaurants.length).toBeGreaterThan(20);
    expect(ids(result)).toEqual(rows.sort((a, b) => Number(b.is_open) - Number(a.is_open) || b.rating - a.rating || a.id.localeCompare(b.id)).map(r => r.id));
    expect(result.restaurants.some(entry => !entry.restaurant.is_open)).toBe(true);
    expect(result.restaurants.every(entry => entry.matches.length === 0)).toBe(true);
    expect(result.reason).toBeNull();
  } finally {
    await db.delete(dishes).where(inArray(dishes.restaurant_id, extra.map(r => r.id)));
    await db.delete(restaurants).where(inArray(restaurants.id, extra.map(r => r.id)));
  }
});

it('uses the requested city for guests and ignores it for a signed-in profile', async () => {
  const guest = await browseRestaurants(null, { city: 'Mumbai' });
  expect(guest.city).toBe('Mumbai');
  expect(guest.restaurants.length).toBeGreaterThan(0);
  expect(guest.restaurants.every(entry => entry.restaurant.city === 'Mumbai')).toBe(true);
  const signed = await browseRestaurants(await profile(), { city: 'Mumbai' });
  expect(signed.signed_in).toBe(true);
  expect(signed.city).toBe('Bengaluru');
  expect(signed.restaurants.every(entry => entry.restaurant.city === 'Bengaluru')).toBe(true);
});

it.each(['veg', 'jain'] as const)('only lists restaurants with safe dishes for a %s user', async diet => {
  const p = await profile(diet);
  const guest = await browseRestaurants(null, {});
  const signed = await browseRestaurants(p, {});
  const expected: string[] = [];
  for (const entry of guest.restaurants) {
    const menu = await getMenu(p, entry.restaurant.id);
    if (menu.dishes.length) expected.push(entry.restaurant.id);
  }
  expect(ids(signed)).toEqual(expected);
  expect(signed.restaurants.length).toBeGreaterThan(0);
  for (const entry of signed.restaurants) {
    const menu = BrowseMenuOut.parse(await browseMenu(p, entry.restaurant.id));
    expect(menu.profile_rules).toEqual({ diet, allergens: p.allergens });
    expect(menu.signed_in).toBe(true);
    expect(menu.dishes.length).toBeGreaterThan(0);
    for (const dish of menu.dishes) {
      if (diet === 'jain') expect(dish.jain_friendly).toBe(true);
      else { expect(dish.veg_type).toBe('veg'); expect(dish.allergens).not.toContain('peanut'); }
    }
    expect(entry.from_price).toBe(Math.min(...menu.dishes.map(d => d.price)));
    expect(entry.eta_minutes).toBe(Math.min(...menu.dishes.map(d => d.eta_minutes)));
  }
});

it('omits a restaurant with no safe dishes while keeping it available to guests', async () => {
  const saved = await db.select().from(dishes).where(eq(dishes.restaurant_id, 'R001'));
  try {
    await db.update(dishes).set({ extra_allergens: ['peanut'] }).where(eq(dishes.restaurant_id, 'R001'));
    expect(ids(await browseRestaurants(null, {}))).toContain('R001');
    expect(ids(await browseRestaurants(await profile(), {}))).not.toContain('R001');
  } finally {
    for (const row of saved) await db.update(dishes).set({ extra_allergens: row.extra_allergens }).where(eq(dishes.id, row.id));
  }
});

it.each(['dosa', 'Dosa Junction 7', 'chicken biryani', 'foodthatdoesnotexist'])('reuses search matches and its honest reason for %s', async q => {
  const p = await profile('nonveg');
  const search = await searchRestaurants(p, { query: q, limit: 20 });
  const result = await browseRestaurants(p, { q });
  expect(result.reason).toBe(search.reason);
  expect(ids(result)).toEqual(search.restaurants.map(entry => entry.restaurant.id));
  expect(result.restaurants.map(entry => entry.matches)).toEqual(search.restaurants.map(entry => entry.dishes));
  expect(result.restaurants.every(entry => entry.matches.length <= 3)).toBe(true);
});

it('preserves the partial-match explanation for a guest in Delhi', async () => {
  const result = await browseRestaurants(null, { city: 'Delhi', q: 'chicken biryani' });
  expect(result.restaurants.length).toBeGreaterThan(0);
  expect(result.reason).toContain("No exact match for 'chicken biryani'");
});

it('filters cuisine, veg dishes, restaurant rating and delivery time', async () => {
  const p = await profile('nonveg');
  const cuisine = await browseRestaurants(p, { cuisine: 'South Indian' });
  expect(cuisine.restaurants.length).toBeGreaterThan(0);
  expect(cuisine.restaurants.every(entry => entry.restaurant.cuisine === 'South Indian')).toBe(true);
  const veg = await browseRestaurants(p, { veg_only: true });
  expect(veg.restaurants.length).toBeGreaterThan(0);
  for (const entry of veg.restaurants) {
    const safe = (await getMenu(p, entry.restaurant.id)).dishes.filter(d => d.veg_type === 'veg');
    expect(safe.length).toBeGreaterThan(0);
    expect(entry.from_price).toBe(Math.min(...safe.map(d => d.price)));
  }
  const all = await browseRestaurants(p, {});
  expect(ids(await browseRestaurants(p, { min_rating: 4.5 }))).toEqual(ids({ ...all, restaurants: all.restaurants.filter(entry => entry.restaurant.rating >= 4.5) }));
  const fast = await browseRestaurants(p, { max_eta_minutes: 30 });
  expect(fast.restaurants.length).toBeGreaterThan(0);
  expect(ids(fast)).toEqual(ids({ ...all, restaurants: all.restaurants.filter(entry => entry.eta_minutes <= 30) }));
  expect((await browseRestaurants(p, { max_eta_minutes: 0 })).restaurants).toEqual([]);
});

it('applies min_rating only to restaurants, even when all matching dishes rate lower', async () => {
  const [saved] = await db.select().from(restaurants).where(eq(restaurants.id, 'R001'));
  const savedDishes = await db.select().from(dishes).where(eq(dishes.restaurant_id, 'R001'));
  try {
    await db.update(restaurants).set({ rating: 5, is_open: true }).where(eq(restaurants.id, 'R001'));
    await db.update(dishes).set({ rating: 1 }).where(eq(dishes.restaurant_id, 'R001'));
    for (const q of [undefined, saved.name]) {
      expect(ids(await browseRestaurants(null, { min_rating: 5, q }))).toContain('R001');
    }
  } finally {
    await db.update(restaurants).set({ rating: saved.rating, is_open: saved.is_open }).where(eq(restaurants.id, 'R001'));
    for (const row of savedDishes) await db.update(dishes).set({ rating: row.rating }).where(eq(dishes.id, row.id));
  }
});

it('uses the restaurant city for a guest menu and preserves signed-in getMenu behavior', async () => {
  const [r] = await db.select().from(restaurants).where(eq(restaurants.city, 'Mumbai'));
  const guest = BrowseMenuOut.parse(await browseMenu(null, r.id));
  expect(guest.signed_in).toBe(false);
  expect(guest.profile_rules).toBeNull();
  expect(guest.restaurant.deliverable).toBe(true);
  const all = await db.select().from(dishes).where(eq(dishes.restaurant_id, r.id));
  expect(guest.dishes).toHaveLength(all.length);
  expect(guest.hidden_by_reason).toEqual({ DIET_BLOCKED: 0, ALLERGEN_BLOCKED: 0 });
  const p = await profile();
  expect(await browseMenu(p, r.id)).toEqual({ ...await getMenu(p, r.id), signed_in: true, profile_rules: { diet: p.diet, allergens: p.allergens } });
  expect((await browseMenu(p, r.id)).restaurant.deliverable).toBe(false);
});

it('returns not found for an unknown restaurant', async () => {
  await expect(browseMenu(null, 'missing')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  await expect(browseMenu(await profile(), 'missing')).rejects.toMatchObject({ code: 'NOT_FOUND' });
});

it('writes nothing to any database table during core browsing', async () => {
  const snapshot = async () => {
    const tables = await pool.query<{ tablename: string }>("SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename");
    const result: Record<string, unknown[]> = {};
    for (const { tablename } of tables.rows) {
      const quoted = '"' + tablename.replaceAll('"', '""') + '"';
      result[tablename] = (await pool.query(`SELECT to_jsonb(t) AS row FROM ${quoted} t ORDER BY to_jsonb(t)::text`)).rows;
    }
    return result;
  };
  const before = await snapshot();
  const p = await profile();
  await browseRestaurants(null, {});
  await browseRestaurants(p, { q: 'dosa' });
  await browseMenu(null, 'R001');
  await browseMenu(p, 'R001');
  expect(await snapshot()).toEqual(before);
});
