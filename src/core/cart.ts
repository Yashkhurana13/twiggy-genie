import { and, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db, type Db, type Tx } from '../db/client';
import { cartItems, carts, dishes } from '../db/schema';
import { readCatalogue, restaurantOut } from './catalogue';
import { AppError } from './errors';
import { cartEta, distanceKm } from './eta';
import { checkDish, mergeRules, type OrderRulesInput } from './guardrails';
import type { CartOut } from './schemas';
import { NO_RULES, type OrderRules, type Profile } from './types';

const inputSchema = z.strictObject({
  dish_id: z.string().min(1), quantity: z.number().optional(), replace_cart: z.boolean().optional(),
  diet: z.string().optional(), exclude_allergens: z.array(z.string()).optional(), max_total: z.number().int().nonnegative().optional(),
});

export async function lockCart(tx: Tx, userId: string) {
  // The insert also serializes the first two writes, before a cart row exists.
  await tx.insert(carts).values({ user_id: userId }).onConflictDoNothing();
  const [cart] = await tx.select().from(carts).where(eq(carts.user_id, userId)).for('update');
  return cart;
}

export async function saveCart(tx: Tx, userId: string, restaurantId: string | null, rules: OrderRules): Promise<void> {
  await tx.update(carts).set({
    restaurant_id: restaurantId, rule_diets: rules.diets, rule_allergens: rules.allergens, rule_max_total: rules.maxTotal,
    // Preserve a change even when two writes land within the same clock tick.
    updated_at: sql`greatest(clock_timestamp(), ${carts.updated_at} + interval '1 microsecond')`,
  }).where(eq(carts.user_id, userId));
}

export async function emptyCart(tx: Tx, userId: string): Promise<void> {
  await tx.delete(cartItems).where(eq(cartItems.user_id, userId));
  await saveCart(tx, userId, null, NO_RULES);
}

export async function readCart(conn: Db | Tx, p: Profile): Promise<CartOut> {
  const [saved] = await conn.select().from(carts).where(eq(carts.user_id, p.userId));
  const items = await conn.select().from(cartItems).where(eq(cartItems.user_id, p.userId)).orderBy(cartItems.dish_id);
  const rows = items.length ? await readCatalogue(conn, inArray(dishes.id, items.map((i) => i.dish_id))) : [];
  const quantities = new Map(items.map((i) => [i.dish_id, i.quantity]));
  const rules: OrderRules = saved ? { diets: saved.rule_diets, allergens: saved.rule_allergens, maxTotal: saved.rule_max_total } : NO_RULES;
  const restaurant = rows[0]?.restaurant;
  const cart: CartOut = {
    restaurant: restaurant ? restaurantOut(p, restaurant) : null,
    items: rows.map(({ dish }) => ({ dish, quantity: quantities.get(dish.id)!, line_total: dish.price * quantities.get(dish.id)! })),
    total: 0, eta_minutes: restaurant ? cartEta(rows.map((r) => r.dish.prep_minutes), distanceKm(p, restaurant)) : 0,
    rules: { diets: rules.diets, allergens: rules.allergens, max_total: rules.maxTotal }, warnings: [],
  };
  cart.total = cart.items.reduce((total, item) => total + item.line_total, 0);
  for (const { dish } of cart.items) {
    for (const violation of checkDish(p, rules, dish, restaurant!)) cart.warnings.push(`${dish.name}: ${violation.message}`);
  }
  if (restaurant && restaurant.city !== p.city) cart.warnings.push('This restaurant is outside your delivery city.');
  if (rules.maxTotal !== null && cart.total > rules.maxTotal) cart.warnings.push(`The cart exceeds your ₹${rules.maxTotal} order limit.`);
  return cart;
}

function dishViolations(p: Profile, cart: CartOut) {
  return cart.items.flatMap(({ dish }) => checkDish(p, cartRules(cart), dish, cart.restaurant!)
    .map((v) => ({ ...v, dish_id: dish.id, name: dish.name })));
}

function addsViolation(p: Profile, before: CartOut, after: CartOut): boolean {
  const previous = new Set(dishViolations(p, before).map((v) => `${v.dish_id}:${v.code}:${v.message}`));
  const added = dishViolations(p, after).some((v) => !previous.has(`${v.dish_id}:${v.code}:${v.message}`));
  const max = after.rules.max_total;
  return added || (max !== null && after.total > max && (before.rules.max_total !== max || before.total <= max));
}

export function checkCart(p: Profile, cart: CartOut, newRules = false): void {
  if (!cart.items.length || !cart.restaurant) throw new AppError('CART_EMPTY', 'Your cart is empty.', 'Add a dish first.');
  const rules = cartRules(cart);
  const violations = dishViolations(p, cart);
  const conflicts = violations.filter((v) => v.code !== 'RESTAURANT_CLOSED');
  if (newRules && conflicts.length) {
    throw new AppError('CART_ITEMS_CONFLICT', `These items break the new rules: ${[...new Set(conflicts.map((v) => v.name))].join(', ')}.`, 'Remove those items before adding the rule.', conflicts);
  }
  if (violations.length) {
    const first = violations[0];
    throw new AppError(first.code, `${first.name}: ${first.message}`, 'Remove the blocked item or choose an open restaurant.', violations);
  }
  if (rules.maxTotal !== null && cart.total > rules.maxTotal) {
    throw new AppError('OVER_MAX_TOTAL', `The cart total of ₹${cart.total} exceeds ₹${rules.maxTotal}.`, 'Ask the user whether to remove an item or change the budget.');
  }
}

function parseInput(input: z.infer<typeof inputSchema>, minimum: number) {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) throw new AppError('INVALID_INPUT', 'Invalid cart input.', 'Use a dish id, a whole quantity and valid order rules.');
  const quantity = parsed.data.quantity ?? 1;
  if (!Number.isInteger(quantity) || quantity < minimum || quantity > 20) {
    throw new AppError('QUANTITY_LIMIT', `Quantity must be ${minimum} to 20 per dish.`, minimum ? 'Choose 1 to 20.' : 'Choose 0 to remove, or 1 to 20.');
  }
  return { ...parsed.data, quantity };
}

function cartRules(cart: CartOut): OrderRules {
  return { diets: cart.rules.diets, allergens: cart.rules.allergens, maxTotal: cart.rules.max_total };
}

function checkNewRules(p: Profile, cart: CartOut, rules: OrderRules, input: OrderRulesInput): void {
  if (!cart.items.length || (input.diet === undefined && input.exclude_allergens === undefined && input.max_total === undefined)) return;
  checkCart(p, { ...cart, rules: { diets: rules.diets, allergens: rules.allergens, max_total: rules.maxTotal } }, true);
}

export async function addToCart(p: Profile, i: { dish_id: string; quantity?: number; replace_cart?: boolean } & OrderRulesInput): Promise<CartOut> {
  const input = parseInput(i, 1);
  return db.transaction(async (tx) => {
    await lockCart(tx, p.userId);
    const current = await readCart(tx, p);
    const rules = mergeRules(cartRules(current), input);
    const [row] = await readCatalogue(tx, eq(dishes.id, input.dish_id));
    if (!row) throw new AppError('NOT_FOUND', 'Dish not found.', 'Choose a dish from the menu.');
    const blocked = checkDish(p, rules, row.dish, row.restaurant);
    if (blocked.length) throw new AppError(blocked[0].code, `${row.dish.name}: ${blocked[0].message}`, 'Choose a safe dish at an open restaurant.', blocked);
    const replacing = current.restaurant !== null && current.restaurant.id !== row.restaurant.id;
    if (replacing && !input.replace_cart) throw new AppError('CART_HAS_OTHER_RESTAURANT', 'Your cart has items from another restaurant.', 'Set replace_cart only after agreeing to replace those items.');
    if (!replacing) checkNewRules(p, current, rules, input);
    if (replacing) await tx.delete(cartItems).where(eq(cartItems.user_id, p.userId));
    const existing = replacing ? 0 : current.items.find((item) => item.dish.id === input.dish_id)?.quantity ?? 0;
    const quantity = existing + input.quantity;
    if (quantity > 20) throw new AppError('QUANTITY_LIMIT', 'A dish can have at most 20 portions.', 'Reduce the quantity.');
    await tx.insert(cartItems).values({ user_id: p.userId, dish_id: input.dish_id, quantity })
      .onConflictDoUpdate({ target: [cartItems.user_id, cartItems.dish_id], set: { quantity } });
    await saveCart(tx, p.userId, row.restaurant.id, rules);
    const cart = await readCart(tx, p);
    checkCart(p, cart);
    return cart;
  });
}

export async function updateCartItem(p: Profile, i: { dish_id: string; quantity: number } & OrderRulesInput): Promise<CartOut> {
  const parsed = z.strictObject({ ...inputSchema.shape, replace_cart: z.never().optional(), quantity: z.number() }).safeParse(i);
  if (!parsed.success) throw new AppError('INVALID_INPUT', 'Invalid cart update.', 'Provide a dish id and quantity.');
  const input = parseInput(parsed.data, 0);
  return db.transaction(async (tx) => {
    await lockCart(tx, p.userId);
    const current = await readCart(tx, p);
    const existing = current.items.find((item) => item.dish.id === input.dish_id);
    if (!existing) throw new AppError('NOT_FOUND', 'That dish is not in your cart.', 'View the cart before updating it.');
    const rules = mergeRules(cartRules(current), input);
    const where = and(eq(cartItems.user_id, p.userId), eq(cartItems.dish_id, input.dish_id));
    if (input.quantity === 0) await tx.delete(cartItems).where(where);
    else await tx.update(cartItems).set({ quantity: input.quantity }).where(where);
    const remaining = current.items.length - (input.quantity === 0 ? 1 : 0);
    await saveCart(tx, p.userId, remaining ? current.restaurant!.id : null, remaining ? rules : NO_RULES);
    const cart = await readCart(tx, p);
    // Removals always work; reductions may keep existing violations, but add none.
    if (input.quantity > 0 && (input.quantity >= existing.quantity || addsViolation(p, current, cart))) {
      checkCart(p, cart, input.diet !== undefined || input.exclude_allergens !== undefined);
    }
    return cart;
  });
}

export async function viewCart(p: Profile): Promise<CartOut> {
  // One snapshot also covers a concurrent first write, when no cart row exists yet.
  return db.transaction((tx) => readCart(tx, p), { isolationLevel: 'repeatable read', accessMode: 'read only' });
}

export async function clearCart(p: Profile): Promise<void> {
  await db.transaction(async (tx) => { await lockCart(tx, p.userId); await emptyCart(tx, p.userId); });
}
