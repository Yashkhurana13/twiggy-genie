import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { db, pool } from '@/db/client';
import { migrateDb } from '@/db/migrate';
import { seed } from '@/db/seed';
import { dishes, restaurants, users } from '@/db/schema';
import { addToCart, clearCart, updateCartItem, viewCart } from '@/core/cart';
import { previewOrder } from '@/core/checkout';
import type { Profile } from '@/core/types';
import { resetDb } from '../helpers/db';

beforeAll(async () => { await migrateDb(); await seed(); });
beforeEach(resetDb);
afterAll(async () => { await pool.end(); });

async function profile(): Promise<Profile> {
  const [r] = await db.select({ lat: restaurants.lat, lng: restaurants.lng }).from(restaurants).where(eq(restaurants.id, 'R001'));
  const [u] = await db.insert(users).values({ name: 'Cart test', address_text: 'Home', city: 'Bengaluru', ...r, diet: 'nonveg' }).returning({ id: users.id });
  return { userId: u.id, name: 'Cart test', addressText: 'Home', city: 'Bengaluru', ...r, diet: 'nonveg', allergens: [], defaultBudget: null };
}

async function withPeanuts(run: () => Promise<void>) {
  const ids = ['D0001', 'D0005'];
  const saved = await db.select().from(dishes).where(inArray(dishes.id, ids));
  try {
    await db.update(dishes).set({ extra_allergens: ['peanut'] }).where(inArray(dishes.id, ids));
    await run();
  } finally {
    for (const dish of saved) await db.update(dishes).set(dish).where(eq(dishes.id, dish.id));
  }
}

it('removes items while saving repeated rules that still conflict with another item', async () => {
  const p = await profile();
  await withPeanuts(async () => {
    await addToCart(p, { dish_id: 'D0001' });
    await addToCart(p, { dish_id: 'D0005', quantity: 2 });
    const cart = await updateCartItem(p, { dish_id: 'D0001', quantity: 0, exclude_allergens: ['peanut'] });
    expect(cart.items.map((item) => item.dish.id)).toEqual(['D0005']);
    expect(cart.rules.allergens).toEqual(['peanut']);
    expect(cart.warnings).toContain('Idli Sambar: This dish contains peanut.');
    await expect(previewOrder(p, {})).rejects.toMatchObject({ code: 'ALLERGEN_BLOCKED' });
    const reduced = await updateCartItem(p, { dish_id: 'D0005', quantity: 1, exclude_allergens: ['peanut'] });
    expect(reduced.items[0].quantity).toBe(1);
    expect(reduced.rules.allergens).toEqual(['peanut']);
    expect(reduced.warnings.length).toBeGreaterThan(0);
    const empty = await updateCartItem(p, { dish_id: 'D0005', quantity: 0, exclude_allergens: ['peanut'] });
    expect(empty.items).toEqual([]);
    expect(empty.rules).toEqual({ diets: [], allergens: [], max_total: null });
  });
});

it('lowers quantities when the changed profile already blocks the dishes', async () => {
  const p = await profile();
  await withPeanuts(async () => {
    await addToCart(p, { dish_id: 'D0001', quantity: 2 });
    await addToCart(p, { dish_id: 'D0005' });
    await db.update(users).set({ allergens: ['peanut'] }).where(eq(users.id, p.userId));
    const changed = { ...p, allergens: ['peanut' as const] };
    const cart = await updateCartItem(changed, { dish_id: 'D0001', quantity: 1, exclude_allergens: ['peanut'] });
    expect(cart.items.map((item) => item.quantity)).toEqual([1, 1]);
    expect(cart.rules.allergens).toEqual(['peanut']);
    expect(cart.warnings).toHaveLength(2);
    await expect(previewOrder(changed, {})).rejects.toMatchObject({ code: 'ALLERGEN_BLOCKED' });
  });
});

it('refuses a quantity reduction when the same call introduces a new violation', async () => {
  const p = await profile();
  await withPeanuts(async () => {
    await addToCart(p, { dish_id: 'D0001', quantity: 2 });
    await expect(updateCartItem(p, { dish_id: 'D0001', quantity: 1, exclude_allergens: ['peanut'] })).rejects.toMatchObject({ code: 'CART_ITEMS_CONFLICT' });
    const cart = await viewCart(p);
    expect(cart.items[0].quantity).toBe(2);
    expect(cart.rules.allergens).toEqual([]);
  });
});

it('allows a quantity reduction toward an existing budget even while still over it', async () => {
  const p = await profile();
  await addToCart(p, { dish_id: 'D0001', quantity: 3, max_total: 1100 });
  const [saved] = await db.select({ price: dishes.price }).from(dishes).where(eq(dishes.id, 'D0001'));
  try {
    await db.update(dishes).set({ price: 600 }).where(eq(dishes.id, 'D0001'));
    const cart = await updateCartItem(p, { dish_id: 'D0001', quantity: 2, max_total: 1100 });
    expect(cart.total).toBe(1200);
    expect(cart.rules.max_total).toBe(1100);
    expect(cart.warnings.length).toBeGreaterThan(0);
    await expect(previewOrder(p, {})).rejects.toMatchObject({ code: 'OVER_MAX_TOTAL' });
  } finally { await db.update(dishes).set(saved).where(eq(dishes.id, 'D0001')); }
});

it('checks replacement rules against the replacement instead of the discarded items', async () => {
  const p = await profile();
  await addToCart(p, { dish_id: 'D0002', exclude_allergens: ['peanut'] });
  const cart = await addToCart(p, { dish_id: 'D0027', replace_cart: true, diet: 'veg', max_total: 500 });
  expect(cart.restaurant?.id).toBe('R002');
  expect(cart.items.map((item) => item.dish.id)).toEqual(['D0027']);
  expect(cart.rules).toEqual({ diets: ['veg'], allergens: ['peanut'], max_total: 500 });
});

it('requires asking the user before changing a budget after OVER_MAX_TOTAL', async () => {
  const p = await profile();
  await addToCart(p, { dish_id: 'D0001', max_total: 500 });
  await expect(addToCart(p, { dish_id: 'D0001' })).rejects.toMatchObject({
    code: 'OVER_MAX_TOTAL', nextStep: 'Ask the user whether to remove an item or change the budget.',
  });
  expect((await viewCart(p)).rules.max_total).toBe(500);
});

it('adds quantities, sets quantities, permits 1 and 20, rejects 0 and 21, and removes with zero', async () => {
  const p = await profile();
  await expect(addToCart(p, { dish_id: 'D0001', quantity: 0 })).rejects.toMatchObject({ code: 'QUANTITY_LIMIT' });
  expect((await addToCart(p, { dish_id: 'D0001' })).items[0].quantity).toBe(1);
  expect((await addToCart(p, { dish_id: 'D0001', quantity: 19 })).items[0].quantity).toBe(20);
  await expect(addToCart(p, { dish_id: 'D0001' })).rejects.toMatchObject({ code: 'QUANTITY_LIMIT' });
  await expect(updateCartItem(p, { dish_id: 'D0001', quantity: 21 })).rejects.toMatchObject({ code: 'QUANTITY_LIMIT' });
  expect((await updateCartItem(p, { dish_id: 'D0001', quantity: 1 })).total).toBe(343);
  expect((await updateCartItem(p, { dish_id: 'D0001', quantity: 0 })).items).toEqual([]);
});

it('blocks diet, added diet rules, every allergen and closed restaurants', async () => {
  const p = await profile();
  await expect(addToCart({ ...p, diet: 'veg' }, { dish_id: 'D0002' })).rejects.toMatchObject({ code: 'DIET_BLOCKED' });
  await expect(addToCart(p, { dish_id: 'D0002', diet: 'veg' })).rejects.toMatchObject({ code: 'DIET_BLOCKED' });
  const [saved] = await db.select().from(dishes).where(eq(dishes.id, 'D0002'));
  try {
    for (const allergen of ['peanut', 'tree_nut', 'dairy', 'gluten', 'soy', 'egg', 'shellfish', 'fish'] as const) {
      await db.update(dishes).set({ allergens: [], extra_allergens: [allergen] }).where(eq(dishes.id, saved.id));
      await expect(addToCart({ ...p, allergens: [allergen] }, { dish_id: saved.id })).rejects.toMatchObject({ code: 'ALLERGEN_BLOCKED' });
      await expect(addToCart(p, { dish_id: saved.id, exclude_allergens: [allergen] })).rejects.toMatchObject({ code: 'ALLERGEN_BLOCKED' });
    }
  } finally { await db.update(dishes).set(saved).where(eq(dishes.id, saved.id)); }
  const [closed] = await db.select({ id: dishes.id }).from(dishes).innerJoin(restaurants, eq(dishes.restaurant_id, restaurants.id)).where(eq(restaurants.is_open, false));
  await expect(addToCart(p, { dish_id: closed.id })).rejects.toMatchObject({ code: 'RESTAURANT_CLOSED' });
});

it.each([
  { diet: 'veg' as const, dish_id: 'D0002' },
  { diet: 'eggetarian' as const, dish_id: 'D0002' },
  { diet: 'jain' as const, dish_id: 'D0001' },
])('cannot weaken a profile diet with a looser order rule: %j', async ({ diet, dish_id }) => {
  const p = { ...await profile(), diet };
  await expect(addToCart(p, { dish_id, diet: 'nonveg' })).rejects.toMatchObject({ code: 'DIET_BLOCKED' });
  expect((await viewCart(p)).items).toEqual([]);
});

it('keeps one restaurant, preserves rules on replacement, and clears them when emptied', async () => {
  const p = await profile();
  await addToCart(p, { dish_id: 'D0001', diet: 'veg', exclude_allergens: ['peanut'], max_total: 1000 });
  const { getMenu } = await import('@/core/catalogue');
  const menu = await getMenu({ ...p, diet: 'veg', allergens: ['peanut'] }, 'R002');
  await expect(addToCart(p, { dish_id: menu.dishes[0].id })).rejects.toMatchObject({ code: 'CART_HAS_OTHER_RESTAURANT' });
  const cart = await addToCart(p, { dish_id: menu.dishes[0].id, replace_cart: true });
  expect(cart.restaurant?.id).toBe('R002');
  expect(cart.restaurant?.deliverable).toBe(false);
  expect(cart.warnings.length).toBeGreaterThan(0);
  expect(cart.rules).toEqual({ diets: ['veg'], allergens: ['peanut'], max_total: 1000 });
  expect((await updateCartItem(p, { dish_id: menu.dishes[0].id, quantity: 0 })).rules).toEqual({ diets: [], allergens: [], max_total: null });
  await addToCart(p, { dish_id: 'D0001', diet: 'veg' });
  await clearCart(p);
  expect((await viewCart(p)).rules).toEqual({ diets: [], allergens: [], max_total: null });
});

it('caps the whole cart and rolls back conflicting rule changes, naming the item', async () => {
  const p = await profile();
  const [saved] = await db.select({ price: dishes.price }).from(dishes).where(eq(dishes.id, 'D0001'));
  const [savedOther] = await db.select({ price: dishes.price }).from(dishes).where(eq(dishes.id, 'D0005'));
  try {
    await db.update(dishes).set({ price: 200 }).where(eq(dishes.id, 'D0001'));
    await db.update(dishes).set({ price: 200 }).where(eq(dishes.id, 'D0005'));
    await addToCart(p, { dish_id: 'D0001', max_total: 300 });
    await expect(addToCart(p, { dish_id: 'D0005' })).rejects.toMatchObject({ code: 'OVER_MAX_TOTAL' });
    await expect(addToCart(p, { dish_id: 'D0001' })).rejects.toMatchObject({ code: 'OVER_MAX_TOTAL' });
    expect((await viewCart(p)).total).toBe(200);
    expect((await updateCartItem(p, { dish_id: 'D0001', quantity: 2, max_total: 500 })).total).toBe(400);
  } finally {
    await db.update(dishes).set(saved).where(eq(dishes.id, 'D0001'));
    await db.update(dishes).set(savedOther).where(eq(dishes.id, 'D0005'));
  }
  await clearCart(p);
  await addToCart(p, { dish_id: 'D0002' });
  await expect(addToCart(p, { dish_id: 'D0001', diet: 'veg' })).rejects.toMatchObject({ code: 'CART_ITEMS_CONFLICT', message: expect.stringContaining('Chettinad Chicken') });
  await expect(updateCartItem(p, { dish_id: 'D0002', quantity: 1, diet: 'veg' })).rejects.toMatchObject({ code: 'CART_ITEMS_CONFLICT', message: expect.stringContaining('Chettinad Chicken') });
  expect((await viewCart(p)).rules.diets).toEqual([]);
});

it('keeps an unsafe cart viewable and allows removal after a profile change', async () => {
  const p = await profile();
  await addToCart(p, { dish_id: 'D0001' });
  await addToCart(p, { dish_id: 'D0002' });
  await db.update(users).set({ diet: 'jain' }).where(eq(users.id, p.userId));
  const changed = { ...p, diet: 'jain' as const };
  expect((await viewCart(changed)).warnings.length).toBeGreaterThan(0);
  await expect(previewOrder(changed, {})).rejects.toMatchObject({ code: 'DIET_BLOCKED' });
  expect((await updateCartItem(changed, { dish_id: 'D0001', quantity: 0 })).items).toHaveLength(1);
  expect((await updateCartItem(changed, { dish_id: 'D0002', quantity: 0 })).rules).toEqual({ diets: [], allergens: [], max_total: null });
});

it('serializes simultaneous first writes and never loses an increment', async () => {
  const p = await profile();
  await Promise.all([addToCart(p, { dish_id: 'D0001' }), addToCart(p, { dish_id: 'D0001' })]);
  expect((await viewCart(p)).items[0].quantity).toBe(2);
  await updateCartItem(p, { dish_id: 'D0001', quantity: 19 });
  const results = await Promise.allSettled([addToCart(p, { dish_id: 'D0001' }), addToCart(p, { dish_id: 'D0001' })]);
  expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  expect((await viewCart(p)).items[0].quantity).toBe(20);
});

it('isolates carts and rejects missing dishes and malformed inputs', async () => {
  const p = await profile();
  const other = await profile();
  await addToCart(p, { dish_id: 'D0001' });
  expect((await viewCart(other)).items).toEqual([]);
  await expect(addToCart(p, { dish_id: 'missing' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  await expect(updateCartItem(other, { dish_id: 'D0001', quantity: 1 })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  await expect(addToCart(p, { dish_id: 'D0001', max_total: -1 })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
});
