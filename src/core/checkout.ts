import { createHash, randomBytes } from 'node:crypto';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db, type Tx } from '../db/client';
import { carts, dishes, orderItems, orders, previews, restaurants, users } from '../db/schema';
import { checkCart, emptyCart, lockCart, readCart, saveCart } from './cart';
import { AppError } from './errors';
import { mergeRules, type OrderRulesInput } from './guardrails';
import { readOrder } from './orders';
import type { CartOut, OrderOut, PreviewOut } from './schemas';
import type { Profile } from './types';

const rulesSchema = z.strictObject({
  diet: z.string().optional(), exclude_allergens: z.array(z.string()).optional(), max_total: z.number().int().nonnegative().optional(),
});
const placeSchema = z.strictObject({ confirmation_id: z.string().min(1).max(200), acknowledge_total: z.number().int().nonnegative().optional() });

function hash(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

async function readProfile(tx: Tx, userId: string): Promise<Profile> {
  const [user] = await tx.select({
    userId: users.id, name: users.name, diet: users.diet, allergens: users.allergens, defaultBudget: users.default_budget,
    city: users.city, lat: users.lat, lng: users.lng, addressText: users.address_text,
  }).from(users).where(eq(users.id, userId)).for('update');
  if (!user) throw new AppError('UNAUTHENTICATED', 'User not found.', 'Sign in again.');
  return user;
}

async function snapshot(tx: Tx, p: Profile, cart: CartOut) {
  const [row] = await tx.select({ revision: sql<string>`${carts.updated_at}::text` }).from(carts).where(eq(carts.user_id, p.userId));
  return {
    profile: {
      userId: p.userId, name: p.name, diet: p.diet, allergens: p.allergens, defaultBudget: p.defaultBudget,
      city: p.city, lat: p.lat, lng: p.lng, addressText: p.addressText,
    },
    revision: row.revision, restaurant_id: cart.restaurant!.id, rules: cart.rules,
    items: cart.items.map(({ dish, quantity }) => ({ dish_id: dish.id, price: dish.price, quantity })),
  };
}

function acknowledgement(p: Profile, total: number): PreviewOut['reasons'] {
  const reasons: PreviewOut['reasons'] = [];
  if (total > 2000) reasons.push('ABOVE_2000');
  if (p.defaultBudget !== null && total > p.defaultBudget) reasons.push('ABOVE_BUDGET');
  return reasons;
}

function checkDelivery(cart: CartOut): void {
  if (!cart.restaurant?.deliverable) throw new AppError('OUT_OF_DELIVERY_AREA', 'This restaurant is outside your delivery city.', 'Choose a restaurant in your city.');
}

async function checkExpiry(tx: Tx, previewId: string): Promise<void> {
  const [row] = await tx.select({ expired: sql<boolean>`${previews.expires_at} <= clock_timestamp()` }).from(previews).where(eq(previews.id, previewId));
  if (row.expired) throw new AppError('CONFIRMATION_EXPIRED', 'This confirmation expired or was replaced.', 'Make a new preview and confirm again.');
}

async function lockCatalogue(tx: Tx, cart: CartOut): Promise<void> {
  await tx.select({ id: restaurants.id }).from(restaurants).where(eq(restaurants.id, cart.restaurant!.id)).for('share');
  await tx.select({ id: dishes.id }).from(dishes).where(inArray(dishes.id, cart.items.map((item) => item.dish.id))).orderBy(dishes.id).for('share');
}

async function lockConfirmations(tx: Tx, userId: string): Promise<void> {
  // Also serialize first previews, when there is no preview row to lock yet.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${userId}, 0))`);
}

export async function previewOrder(p: Profile, i: OrderRulesInput): Promise<PreviewOut> {
  const parsed = rulesSchema.safeParse(i);
  if (!parsed.success) throw new AppError('INVALID_INPUT', 'Invalid order rules.', 'Use supported diet, allergen and budget rules.');
  return db.transaction(async (tx) => {
    await lockConfirmations(tx, p.userId);
    await lockCart(tx, p.userId);
    const current = await readCart(tx, p);
    const rules = mergeRules({ diets: current.rules.diets, allergens: current.rules.allergens, maxTotal: current.rules.max_total }, parsed.data);
    let cart = { ...current, rules: { diets: rules.diets, allergens: rules.allergens, max_total: rules.maxTotal } };
    checkCart(p, cart, parsed.data.diet !== undefined || parsed.data.exclude_allergens !== undefined);
    checkDelivery(cart);
    await saveCart(tx, p.userId, cart.restaurant!.id, rules);
    cart = await readCart(tx, p);
    checkCart(p, cart);
    const saved = await snapshot(tx, p, cart);
    const confirmation = randomBytes(32).toString('base64url');
    await tx.update(previews).set({ expires_at: sql`clock_timestamp()` }).where(and(eq(previews.user_id, p.userId), isNull(previews.used_at)));
    const [preview] = await tx.insert(previews).values({
      user_id: p.userId, confirmation_hash: hash(confirmation), cart_hash: hash(JSON.stringify(saved)), snapshot: saved,
      total: cart.total, expires_at: sql`clock_timestamp() + interval '10 minutes'`,
    }).returning({ expires_at: previews.expires_at });
    const reasons = acknowledgement(p, cart.total);
    return { ...cart, address: p.addressText, confirmation_id: confirmation, expires_at: preview.expires_at.toISOString(), needs_acknowledgement: reasons.length > 0, reasons };
  });
}

export async function placeOrder(p: Profile, i: { confirmation_id: string; acknowledge_total?: number }): Promise<OrderOut> {
  if (!i || typeof i.confirmation_id !== 'string' || !i.confirmation_id) throw new AppError('CONFIRMATION_INVALID', 'A confirmation id is required.', 'Preview the order first.');
  const parsed = placeSchema.safeParse(i);
  if (!parsed.success) throw new AppError('INVALID_INPUT', 'Invalid confirmation input.', 'Use the confirmation id and exact whole-rupee acknowledgement total.');
  return db.transaction(async (tx) => {
    await lockConfirmations(tx, p.userId);
    // 1. Lock and validate this user's confirmation, using database time.
    const [preview] = await tx.select().from(previews).where(and(eq(previews.confirmation_hash, hash(parsed.data.confirmation_id)), eq(previews.user_id, p.userId))).for('update');
    if (!preview) throw new AppError('CONFIRMATION_INVALID', 'Confirmation not found.', 'Preview the order first.');
    await checkExpiry(tx, preview.id);
    // 2. A repeat confirmation points to the order it already created.
    if (preview.used_at) {
      const [order] = await tx.select({ id: orders.id }).from(orders).where(and(eq(orders.preview_id, preview.id), eq(orders.user_id, p.userId)));
      throw new AppError('CONFIRMATION_USED', 'This confirmation has already been used.', 'Track the existing order.', { order_id: order?.id });
    }
    // 3. Read the current profile and cart while holding their locks.
    const profile = await readProfile(tx, p.userId);
    await lockCart(tx, profile.userId);
    let cart = await readCart(tx, profile);
    if (!cart.items.length) throw new AppError('CART_CHANGED', 'The cart changed after preview.', 'Make a new preview and confirm again.');
    await lockCatalogue(tx, cart);
    cart = await readCart(tx, profile);
    const current = await snapshot(tx, profile, cart);
    if (hash(JSON.stringify(current)) !== preview.cart_hash || cart.total !== preview.total) {
      throw new AppError('CART_CHANGED', 'The cart, prices, address or profile changed after preview.', 'Make a new preview and confirm again.');
    }
    // 4. Recheck every safety and delivery rule against current catalogue facts.
    checkCart(profile, cart);
    checkDelivery(cart);
    // 5. Require the exact total when either acknowledgement threshold applies.
    if (acknowledgement(profile, cart.total).length && parsed.data.acknowledge_total !== cart.total) {
      throw new AppError('ACKNOWLEDGEMENT_REQUIRED', `Confirm the exact total of ₹${cart.total}.`, `Ask the user again, then pass acknowledge_total: ${cart.total}.`);
    }
    // 6. Consume the confirmation and create the order in this transaction.
    await checkExpiry(tx, preview.id);
    const [order] = await tx.insert(orders).values({
      user_id: profile.userId, preview_id: preview.id, restaurant_id: cart.restaurant!.id,
      address_text: profile.addressText, total: cart.total, eta_minutes: cart.eta_minutes, placed_at: sql`clock_timestamp()`,
    }).returning({ id: orders.id });
    await tx.insert(orderItems).values(cart.items.map(({ dish, quantity }) => ({ order_id: order.id, dish_id: dish.id, name: dish.name, unit_price: dish.price, quantity })));
    await tx.update(previews).set({ used_at: sql`clock_timestamp()` }).where(eq(previews.id, preview.id));
    await emptyCart(tx, profile.userId);
    return readOrder(tx, profile.userId, order.id);
  });
}
