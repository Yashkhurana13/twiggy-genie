import { sql } from 'drizzle-orm';
import { db } from '@/db/client';
import { usageCounters } from '@/db/schema';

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
