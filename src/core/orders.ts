import { and, desc, eq, getTableColumns, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db, type Db, type Tx } from '../db/client';
import { dishes, orderItems, orders, restaurants } from '../db/schema';
import { readCatalogue, restaurantOut } from './catalogue';
import { AppError } from './errors';
import { checkDish } from './guardrails';
import { ORDER_STATUS_THRESHOLDS, statusAt, timeline } from './order-status';
import type { DishOut, OrderOut, RestaurantOut } from './schemas';
import { NO_RULES, type Profile } from './types';

const orderFields = { ...getTableColumns(orders), restaurant: { id: restaurants.id, name: restaurants.name }, now: sql`clock_timestamp()`.mapWith(orders.placed_at) };
type OrderRow = typeof orders.$inferSelect & { restaurant: OrderOut['restaurant']; now: Date };
const itemFields = { dish_id: orderItems.dish_id, name: orderItems.name, unit_price: orderItems.unit_price, quantity: orderItems.quantity };
type OrderItem = Pick<typeof orderItems.$inferSelect, keyof typeof itemFields>;

function notFound(): never {
  throw new AppError('NOT_FOUND', 'Order not found.', 'Choose one of your own orders.');
}

function formatOrder(row: OrderRow, items: OrderItem[]): OrderOut {
  const status = statusAt(row.placed_at, row.cancelled_at, row.now);
  return {
    id: row.id, restaurant: row.restaurant, status, items: items.map((item) => ({ ...item, line_total: item.unit_price * item.quantity })),
    total: row.total, address: row.address_text, eta_minutes: row.eta_minutes, placed_at: row.placed_at.toISOString(),
    timeline: timeline(row.placed_at, row.cancelled_at, row.now), can_cancel: status === 'PLACED' || status === 'ACCEPTED',
  };
}

export async function readOrder(conn: Db | Tx, userId: string, orderId?: string): Promise<OrderOut> {
  if (orderId !== undefined && !z.uuid().safeParse(orderId).success) notFound();
  const [row] = await conn.select(orderFields).from(orders).innerJoin(restaurants, eq(orders.restaurant_id, restaurants.id))
    .where(and(eq(orders.user_id, userId), orderId === undefined ? undefined : eq(orders.id, orderId)))
    .orderBy(desc(orders.placed_at), desc(orders.id)).limit(1);
  if (!row) notFound();
  const items = await conn.select(itemFields).from(orderItems).where(eq(orderItems.order_id, row.id)).orderBy(orderItems.dish_id);
  return formatOrder(row, items);
}

export async function trackOrder(p: Profile, orderId?: string): Promise<OrderOut> {
  return readOrder(db, p.userId, orderId);
}

export async function cancelOrder(p: Profile, orderId: string): Promise<OrderOut> {
  if (!z.uuid().safeParse(orderId).success) notFound();
  const cancelSeconds = ORDER_STATUS_THRESHOLDS.find((t) => t.status === 'PREPARING')!.seconds;
  const [row] = await db.update(orders).set({ cancelled_at: sql`clock_timestamp()` })
    .where(and(eq(orders.id, orderId), eq(orders.user_id, p.userId), isNull(orders.cancelled_at),
      sql`${orders.placed_at} > clock_timestamp() - ${cancelSeconds} * interval '1 second'`))
    .returning({ id: orders.id });
  if (row) return readOrder(db, p.userId, row.id);
  await readOrder(db, p.userId, orderId);
  throw new AppError('CANNOT_CANCEL', 'This order can no longer be cancelled.', 'Track the order for its current status.');
}

export async function listOrders(p: Profile): Promise<OrderOut[]> {
  const rows = await db.select(orderFields).from(orders).innerJoin(restaurants, eq(orders.restaurant_id, restaurants.id))
    .where(eq(orders.user_id, p.userId)).orderBy(desc(orders.placed_at), desc(orders.id));
  if (!rows.length) return [];
  const items = await db.select({ ...itemFields, order_id: orderItems.order_id }).from(orderItems)
    .where(inArray(orderItems.order_id, rows.map(row => row.id))).orderBy(orderItems.dish_id);
  const byOrder = new Map<string, OrderItem[]>();
  for (const { order_id, ...item } of items) {
    const lines = byOrder.get(order_id) ?? [];
    lines.push(item); byOrder.set(order_id, lines);
  }
  return rows.map(row => formatOrder(row, byOrder.get(row.id) ?? []));
}

export async function usualOrders(p: Profile): Promise<{ dish: DishOut; restaurant: RestaurantOut; times: number }[]> {
  const counts = await db.select({ dish_id: orderItems.dish_id, times: sql<number>`count(*)::int` })
    .from(orderItems).innerJoin(orders, eq(orderItems.order_id, orders.id))
    .where(and(eq(orders.user_id, p.userId), isNull(orders.cancelled_at))).groupBy(orderItems.dish_id);
  if (!counts.length) return [];
  const times = new Map(counts.map((row) => [row.dish_id, row.times]));
  const rows = await readCatalogue(db, inArray(dishes.id, counts.map((row) => row.dish_id)));
  return rows.filter(({ dish, restaurant }) => restaurant.city === p.city && checkDish(p, NO_RULES, dish, restaurant).length === 0)
    .map(({ dish, restaurant }) => ({ dish, restaurant: restaurantOut(p, restaurant), times: times.get(dish.id)! }))
    .sort((a, b) => b.times - a.times || b.dish.rating - a.dish.rating || a.dish.id.localeCompare(b.dish.id));
}
