import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { count, eq, like, sql } from 'drizzle-orm';
import { db, pool } from '@/db/client';
import { migrateDb } from '@/db/migrate';
import { seed } from '@/db/seed';
import { accessTokens, carts, cartItems, conversations, dishes, orders, orderItems, previews, restaurants, users, usageCounters } from '@/db/schema';
import { resetDb } from '../helpers/db';
import { GET } from '@/app/api/health/route';

beforeAll(async () => {
  await migrateDb();
  await seed();
  await seed();
  await resetDb();
});
afterAll(async () => { await pool.end(); });

it('seeds twice without duplicates and preserves the canonical dish', async () => {
  expect(await db.select({ count: count() }).from(restaurants)).toEqual([{ count: 120 }]);
  expect(await db.select({ count: count() }).from(dishes)).toEqual([{ count: 3000 }]);
  expect(await db.select({ count: count() }).from(restaurants).where(eq(restaurants.is_open, false))).toEqual([{ count: 9 }]);
  const [dish] = await db.select({ name: dishes.name, price: dishes.price }).from(dishes).where(eq(dishes.id, 'D0001'));
  expect(dish).toEqual({ name: 'Mysore Masala Dosa', price: 343 });
});

it('adds missing fish allergens to every Fish Fry without changing source tags', async () => {
  const fish = await db.select({ allergens: dishes.allergens, extra: dishes.extra_allergens }).from(dishes).where(like(dishes.name, 'Fish Fry%'));
  expect(fish.length).toBeGreaterThan(0);
  for (const row of fish) expect(row.extra).toContain('fish');
});

async function insertUser() {
  const [user] = await db.insert(users).values({
    name: 'Test user', address_text: 'City centre', city: 'Bengaluru', lat: 12.97, lng: 77.59,
    diet: 'veg', allergens: ['peanut'], is_eval: true,
  }).returning({ id: users.id });
  return user.id;
}

it('enforces unique token, confirmation and order-preview references', async () => {
  const userId = await insertUser();
  const hash = randomUUID();
  const token = { user_id: userId, token_hash: hash, kind: 'eval' as const, expires_at: new Date(Date.now() + 60000) };
  await db.insert(accessTokens).values(token);
  await expect(db.insert(accessTokens).values(token)).rejects.toThrow();
  const preview = { user_id: userId, confirmation_hash: hash, cart_hash: 'cart-hash', snapshot: {}, total: 343, expires_at: token.expires_at };
  const [saved] = await db.insert(previews).values(preview).returning({ id: previews.id });
  await expect(db.insert(previews).values(preview)).rejects.toThrow();
  const order = { user_id: userId, preview_id: saved.id, restaurant_id: 'R001', address_text: 'City centre', total: 343, eta_minutes: 20 };
  await db.insert(orders).values(order);
  await expect(db.insert(orders).values(order)).rejects.toThrow();
  await db.delete(users).where(eq(users.id, userId));
});

it('cascades user deletion through all owned tables and retains the catalogue', async () => {
  const userId = await insertUser();
  await db.insert(accessTokens).values({ user_id: userId, token_hash: randomUUID(), kind: 'mcp', expires_at: new Date(Date.now() + 60000) });
  await db.insert(carts).values({ user_id: userId, restaurant_id: 'R001' });
  await db.insert(cartItems).values({ user_id: userId, dish_id: 'D0001', quantity: 1 });
  const [preview] = await db.insert(previews).values({ user_id: userId, confirmation_hash: randomUUID(), cart_hash: 'cart', snapshot: {}, total: 343, expires_at: new Date() }).returning({ id: previews.id });
  const [order] = await db.insert(orders).values({ user_id: userId, preview_id: preview.id, restaurant_id: 'R001', address_text: 'City centre', total: 343, eta_minutes: 20 }).returning({ id: orders.id });
  await db.insert(orderItems).values({ order_id: order.id, dish_id: 'D0001', name: 'Mysore Masala Dosa', unit_price: 343, quantity: 1 });
  await db.insert(conversations).values({ user_id: userId });
  await db.delete(users).where(eq(users.id, userId));
  for (const table of [accessTokens, carts, cartItems, previews, orders, orderItems, conversations]) {
    expect(await db.select({ count: count() }).from(table)).toEqual([{ count: 0 }]);
  }
  expect(await db.select({ count: count() }).from(dishes)).toEqual([{ count: 3000 }]);
});

it('resetDb removes user data and counters without touching catalogue rows', async () => {
  await insertUser();
  await db.insert(usageCounters).values({ key: 'test-limit', window_start: new Date(), count: 1 });
  await resetDb();
  expect(await db.select({ count: count() }).from(users)).toEqual([{ count: 0 }]);
  expect(await db.select({ count: count() }).from(usageCounters)).toEqual([{ count: 0 }]);
  expect(await db.select({ count: count() }).from(restaurants)).toEqual([{ count: 120 }]);
});

it('answers health only after querying Postgres', async () => {
  expect(await (await GET(new Request('http://twiggy.test/api/health'))).json()).toEqual({ ok: true });
  await db.execute(sql`select 1`);
});
