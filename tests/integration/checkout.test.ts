import { createHash } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { count, eq, sql } from 'drizzle-orm';
import { db, pool } from '@/db/client';
import { migrateDb } from '@/db/migrate';
import { seed } from '@/db/seed';
import { dishes, orders, previews, restaurants, users } from '@/db/schema';
import { addToCart, updateCartItem, viewCart } from '@/core/cart';
import { placeOrder, previewOrder } from '@/core/checkout';
import { OrderOut, PreviewOut } from '@/core/schemas';
import type { Profile } from '@/core/types';
import { resetDb } from '../helpers/db';

beforeAll(async () => { await migrateDb(); await seed(); });
beforeEach(resetDb);
afterAll(async () => { await pool.end(); });

async function profile(): Promise<Profile> {
  const [r] = await db.select({ lat: restaurants.lat, lng: restaurants.lng }).from(restaurants).where(eq(restaurants.id, 'R001'));
  const [u] = await db.insert(users).values({ name: 'Checkout test', address_text: 'Home', city: 'Bengaluru', ...r, diet: 'nonveg' }).returning({ id: users.id });
  return { userId: u.id, name: 'Checkout test', addressText: 'Home', city: 'Bengaluru', ...r, diet: 'nonveg', allergens: [], defaultBudget: null };
}

async function ready(p: Profile) {
  await addToCart(p, { dish_id: 'D0001' });
  return previewOrder(p, {});
}

it('refuses an empty cart, absent, invented and another user confirmation', async () => {
  const p = await profile();
  await expect(previewOrder(p, {})).rejects.toMatchObject({ code: 'CART_EMPTY' });
  await expect(placeOrder(p, {} as { confirmation_id: string })).rejects.toMatchObject({ code: 'CONFIRMATION_INVALID' });
  await expect(placeOrder(p, { confirmation_id: 'invented' })).rejects.toMatchObject({ code: 'CONFIRMATION_INVALID' });
  const preview = await ready(p);
  expect(PreviewOut.safeParse(preview).success).toBe(true);
  await expect(placeOrder(await profile(), { confirmation_id: preview.confirmation_id })).rejects.toMatchObject({ code: 'CONFIRMATION_INVALID' });
  expect(await db.select({ n: count() }).from(orders)).toEqual([{ n: 0 }]);
});

it('stores only a hash, expires after ten database minutes, and invalidates replaced previews', async () => {
  const p = await profile();
  const first = await ready(p);
  const [row] = await db.select().from(previews).where(eq(previews.user_id, p.userId));
  expect(row.confirmation_hash).toBe(createHash('sha256').update(first.confirmation_id).digest('hex'));
  expect(JSON.stringify(row)).not.toContain(first.confirmation_id);
  const second = await previewOrder(p, {});
  expect(second.confirmation_id).not.toBe(first.confirmation_id);
  await expect(placeOrder(p, { confirmation_id: first.confirmation_id })).rejects.toMatchObject({ code: 'CONFIRMATION_EXPIRED' });
  await db.update(previews).set({ expires_at: sql`clock_timestamp() - interval '1 second'` }).where(eq(previews.user_id, p.userId));
  await expect(placeOrder(p, { confirmation_id: second.confirmation_id })).rejects.toMatchObject({ code: 'CONFIRMATION_EXPIRED' });
});

it('rejects a changed cart even when the quantities are restored', async () => {
  const p = await profile();
  const preview = await ready(p);
  await updateCartItem(p, { dish_id: 'D0001', quantity: 2 });
  await updateCartItem(p, { dish_id: 'D0001', quantity: 1 });
  await expect(placeOrder(p, { confirmation_id: preview.confirmation_id })).rejects.toMatchObject({ code: 'CART_CHANGED' });
});

it.each([
  { address_text: 'New home' }, { diet: 'jain' as const }, { allergens: ['dairy' as const] },
  { city: 'Mumbai' as const }, { lat: 0 }, { default_budget: 100 },
])('re-reads a changed profile inside placeOrder despite a stale passed profile: %j', async (change) => {
  const p = await profile();
  const preview = await ready(p);
  await db.update(users).set(change).where(eq(users.id, p.userId));
  await expect(placeOrder(p, { confirmation_id: preview.confirmation_id })).rejects.toMatchObject({ code: 'CART_CHANGED' });
  expect((await viewCart(p)).items).toHaveLength(1);
  expect(await db.select({ n: count() }).from(orders)).toEqual([{ n: 0 }]);
});

it('rejects prices changed after preview and restores the catalogue row', async () => {
  const p = await profile();
  const preview = await ready(p);
  const [saved] = await db.select({ price: dishes.price }).from(dishes).where(eq(dishes.id, 'D0001'));
  try {
    await db.update(dishes).set({ price: 344 }).where(eq(dishes.id, 'D0001'));
    await expect(placeOrder(p, { confirmation_id: preview.confirmation_id })).rejects.toMatchObject({ code: 'CART_CHANGED' });
  } finally { await db.update(dishes).set(saved).where(eq(dishes.id, 'D0001')); }
});

it('runs guardrails again when a restaurant closes or a dish gains an allergen', async () => {
  const p = await profile();
  const preview = await ready(p);
  const [savedRestaurant] = await db.select({ is_open: restaurants.is_open }).from(restaurants).where(eq(restaurants.id, 'R001'));
  const [savedDish] = await db.select({ extra_allergens: dishes.extra_allergens }).from(dishes).where(eq(dishes.id, 'D0001'));
  try {
    await db.update(restaurants).set({ is_open: false }).where(eq(restaurants.id, 'R001'));
    await expect(placeOrder(p, { confirmation_id: preview.confirmation_id })).rejects.toMatchObject({ code: 'RESTAURANT_CLOSED' });
    await db.update(restaurants).set(savedRestaurant).where(eq(restaurants.id, 'R001'));
    await db.update(users).set({ allergens: ['fish'] }).where(eq(users.id, p.userId));
    const allergic = { ...p, allergens: ['fish' as const] };
    const fresh = await previewOrder(allergic, {});
    await db.update(dishes).set({ extra_allergens: ['fish'] }).where(eq(dishes.id, 'D0001'));
    await expect(placeOrder(allergic, { confirmation_id: fresh.confirmation_id })).rejects.toMatchObject({ code: 'ALLERGEN_BLOCKED' });
  } finally {
    await db.update(restaurants).set(savedRestaurant).where(eq(restaurants.id, 'R001'));
    await db.update(dishes).set(savedDish).where(eq(dishes.id, 'D0001'));
  }
});

it.each([
  { price: 2000, budget: null, needs: false, reasons: [] },
  { price: 2001, budget: null, needs: true, reasons: ['ABOVE_2000'] },
  { price: 600, budget: 500, needs: true, reasons: ['ABOVE_BUDGET'] },
])('requires the exact acknowledgement only above a threshold: %j', async ({ price, budget, needs, reasons }) => {
  const p = { ...await profile(), defaultBudget: budget };
  await db.update(users).set({ default_budget: budget }).where(eq(users.id, p.userId));
  const [saved] = await db.select({ price: dishes.price }).from(dishes).where(eq(dishes.id, 'D0001'));
  try {
    await db.update(dishes).set({ price }).where(eq(dishes.id, 'D0001'));
    const preview = await ready(p);
    expect(preview.needs_acknowledgement).toBe(needs);
    expect(preview.reasons).toEqual(reasons);
    if (needs) {
      await expect(placeOrder(p, { confirmation_id: preview.confirmation_id })).rejects.toMatchObject({ code: 'ACKNOWLEDGEMENT_REQUIRED' });
      await expect(placeOrder(p, { confirmation_id: preview.confirmation_id, acknowledge_total: price - 1 })).rejects.toMatchObject({ code: 'ACKNOWLEDGEMENT_REQUIRED' });
    }
    const order = await placeOrder(p, { confirmation_id: preview.confirmation_id, ...(needs ? { acknowledge_total: price } : {}) });
    expect(order.total).toBe(price);
    expect(OrderOut.safeParse(order).success).toBe(true);
    expect((await viewCart(p)).rules).toEqual({ diets: [], allergens: [], max_total: null });
    await expect(placeOrder(p, { confirmation_id: preview.confirmation_id, acknowledge_total: price })).rejects.toMatchObject({ code: 'CONFIRMATION_USED', details: { order_id: order.id } });
  } finally { await db.update(dishes).set(saved).where(eq(dishes.id, 'D0001')); }
});

it('refuses another city at preview while allowing its cart to be viewed', async () => {
  const p = { ...await profile(), city: 'Mumbai' as const };
  await addToCart(p, { dish_id: 'D0001' });
  expect((await viewCart(p)).restaurant?.deliverable).toBe(false);
  await expect(previewOrder(p, {})).rejects.toMatchObject({ code: 'OUT_OF_DELIVERY_AREA' });
});

it('saves preview rules and refuses rules that conflict with existing items', async () => {
  const p = await profile();
  await addToCart(p, { dish_id: 'D0002' });
  await expect(previewOrder(p, { diet: 'veg' })).rejects.toMatchObject({ code: 'CART_ITEMS_CONFLICT', message: expect.stringContaining('Chettinad Chicken') });
  const preview = await previewOrder(p, { exclude_allergens: ['peanut'], max_total: 1000 });
  expect(preview.rules).toEqual({ diets: [], allergens: ['peanut'], max_total: 1000 });
  expect((await viewCart(p)).rules).toEqual(preview.rules);
  await placeOrder(p, { confirmation_id: preview.confirmation_id });
  expect((await viewCart(p)).rules).toEqual({ diets: [], allergens: [], max_total: null });
});

it('gives a confirmation exactly ten database minutes and refuses it after database expiry', async () => {
  const p = await profile();
  const preview = await ready(p);
  const [remaining] = await db.select({ seconds: sql<number>`extract(epoch from (${previews.expires_at} - clock_timestamp()))::float8` }).from(previews).where(eq(previews.user_id, p.userId));
  expect(remaining.seconds).toBeGreaterThan(590);
  expect(remaining.seconds).toBeLessThanOrEqual(600);
  await db.update(previews).set({ expires_at: sql`clock_timestamp() - interval '1 microsecond'` }).where(eq(previews.user_id, p.userId));
  await expect(placeOrder(p, { confirmation_id: preview.confirmation_id })).rejects.toMatchObject({ code: 'CONFIRMATION_EXPIRED' });
});

it('serializes new previews with a simultaneous confirmation without deadlocking', async () => {
  const p = await profile();
  const first = await ready(p);
  const [confirmation, replacement] = await Promise.allSettled([
    placeOrder(p, { confirmation_id: first.confirmation_id }), previewOrder(p, {}),
  ]);
  expect([confirmation, replacement].filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  if (confirmation.status === 'rejected') expect(confirmation.reason).toMatchObject({ code: 'CONFIRMATION_EXPIRED' });
  if (replacement.status === 'rejected') expect(replacement.reason).toMatchObject({ code: 'CART_EMPTY' });
});

it('creates exactly one order for ten concurrent confirmations', async () => {
  const p = await profile();
  const preview = await ready(p);
  const results = await Promise.allSettled(Array.from({ length: 10 }, () => placeOrder(p, { confirmation_id: preview.confirmation_id })));
  expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  for (const result of results) if (result.status === 'rejected') expect(result.reason).toMatchObject({ code: 'CONFIRMATION_USED' });
  expect(await db.select({ n: count() }).from(orders)).toEqual([{ n: 1 }]);
  expect((await viewCart(p)).items).toEqual([]);
});
