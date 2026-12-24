import { randomUUID } from 'node:crypto';
import { and, count, eq, lte, sql } from 'drizzle-orm';
import { db } from '@/db/client';
import { orderStreamLeases, usageCounters } from '@/db/schema';
import { AppError } from './errors';

export const ORDER_STREAM_LIFETIME_MS = 300_000;

export async function acquireOrderStream(userId: string): Promise<() => Promise<void>> {
  const id = randomUUID();
  await db.transaction(async (tx) => {
    // Serialize admission per user across processes; no connection stays open during SSE.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`order-stream:user:${userId}`}, 0))`);
    await tx.delete(orderStreamLeases).where(and(eq(orderStreamLeases.user_id, userId), lte(orderStreamLeases.expires_at, sql`clock_timestamp()`)));
    const [result] = await tx.select({ count: count() }).from(orderStreamLeases).where(eq(orderStreamLeases.user_id, userId));
    if (result.count >= 5) {
      throw new AppError('RATE_LIMITED', 'Too many open order streams.', 'Close an order stream and try again, or retry in 310 seconds.', undefined, 310);
    }
    // Streams stop after 300 seconds; the grace period also covers a crashed process.
    await tx.insert(orderStreamLeases).values({ id, user_id: userId, expires_at: sql`clock_timestamp() + interval '310 seconds'` });
  });
  return async () => {
    await db.delete(orderStreamLeases).where(and(eq(orderStreamLeases.id, id), eq(orderStreamLeases.user_id, userId)));
  };
}

type LimitReservation = { keys: string[]; windowStart: Date; over: boolean };

export async function hitLimit(key: string, max: number, windowMs: number): Promise<boolean> {
  return (await reserveLimits([key], max, windowMs)).over;
}

export async function reserveLimits(keys: string[], max: number, windowMs: number): Promise<LimitReservation> {
  if (!keys.length || !Number.isSafeInteger(max) || max < 1 || !Number.isSafeInteger(windowMs) || windowMs < 1) {
    throw new Error('Invalid rate limit configuration.');
  }
  const windowStart = new Date(Math.floor(Date.now() / windowMs) * windowMs);
  const sortedKeys = [...new Set(keys)].sort();
  // Reserve every key in one statement; refunds use the same lock order.
  const counters = await db.insert(usageCounters).values(
    sortedKeys.map((key) => ({ key, window_start: windowStart, count: 1 })),
  )
    .onConflictDoUpdate({
      target: [usageCounters.key, usageCounters.window_start],
      set: { count: sql`${usageCounters.count} + 1` },
    }).returning({ count: usageCounters.count });
  return { keys: sortedKeys, windowStart, over: counters.some((counter) => counter.count > max) };
}

export async function releaseLimits(reservation: LimitReservation): Promise<void> {
  await db.insert(usageCounters).values(
    reservation.keys.map((key) => ({ key, window_start: reservation.windowStart, count: 0 })),
  ).onConflictDoUpdate({
    target: [usageCounters.key, usageCounters.window_start],
    set: { count: sql`greatest(${usageCounters.count} - 1, 0)` },
  });
}
