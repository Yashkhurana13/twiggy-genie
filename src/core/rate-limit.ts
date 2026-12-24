import { sql } from 'drizzle-orm';
import { db } from '@/db/client';
import { usageCounters } from '@/db/schema';

export async function hitLimit(key: string, max: number, windowMs: number): Promise<boolean> {
  if (!Number.isSafeInteger(max) || max < 1 || !Number.isSafeInteger(windowMs) || windowMs < 1) {
    throw new Error('Invalid rate limit configuration.');
  }
  const windowStart = new Date(Math.floor(Date.now() / windowMs) * windowMs);
  const [counter] = await db.insert(usageCounters).values({ key, window_start: windowStart, count: 1 })
    .onConflictDoUpdate({
      target: [usageCounters.key, usageCounters.window_start],
      set: { count: sql`${usageCounters.count} + 1` },
    }).returning({ count: usageCounters.count });
  return counter.count > max;
}
