import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { sql } from 'drizzle-orm';
import { db, pool } from '@/db/client';
import { migrateDb } from '@/db/migrate';
import { users } from '@/db/schema';
import { acquireOrderStream, hitLimit } from '@/core/rate-limit';
import { resetDb } from '../helpers/db';

beforeAll(migrateDb);
beforeEach(resetDb);
afterEach(() => { vi.restoreAllMocks(); });
afterAll(async () => { await pool.end(); });

async function user() {
  const [row] = await db.insert(users).values({ name: 'Stream test', address_text: 'Home', city: 'Bengaluru', lat: 12.97, lng: 77.59, diet: 'nonveg' }).returning({ id: users.id });
  return row.id;
}

it('atomically admits five concurrent streams per user and releases slots idempotently', async () => {
  const id = await user();
  const results = await Promise.allSettled(Array.from({ length: 10 }, () => acquireOrderStream(id)));
  const releases = results.flatMap((result) => result.status === 'fulfilled' ? [result.value] : []);
  expect(releases).toHaveLength(5);
  for (const result of results) if (result.status === 'rejected') expect(result.reason).toMatchObject({ code: 'RATE_LIMITED', retryAfter: expect.any(Number) });
  await expect(acquireOrderStream(await user())).resolves.toEqual(expect.any(Function));
  await releases[0]();
  await releases[0]();
  const replacement = await acquireOrderStream(id);
  await expect(acquireOrderStream(id)).rejects.toMatchObject({ code: 'RATE_LIMITED' });
  await Promise.all([...releases.slice(1), replacement].map((release) => release()));
  const rows = await db.execute(sql`SELECT * FROM order_stream_leases WHERE user_id = ${id}`);
  expect(rows.rows).toHaveLength(0);
});

it('recovers expired leases left by a crashed process, using database time', async () => {
  const id = await user();
  await Promise.all(Array.from({ length: 5 }, () => acquireOrderStream(id)));
  const expiry = await db.execute<{ live: boolean }>(sql`SELECT bool_and(expires_at > clock_timestamp() + interval '300 seconds' AND expires_at <= clock_timestamp() + interval '310 seconds') AS live FROM order_stream_leases WHERE user_id = ${id}`);
  expect(expiry.rows[0].live).toBe(true);
  await expect(acquireOrderStream(id)).rejects.toMatchObject({ code: 'RATE_LIMITED' });
  await db.execute(sql`UPDATE order_stream_leases SET expires_at = clock_timestamp() - interval '1 second' WHERE user_id = ${id}`);
  const release = await acquireOrderStream(id);
  const rows = await db.execute(sql`SELECT * FROM order_stream_leases WHERE user_id = ${id}`);
  expect(rows.rows).toHaveLength(1);
  await release();
});

it('reserves one shared user budget atomically without blocking other users', async () => {
  const now = Date.now();
  vi.spyOn(Date, 'now').mockReturnValue(now);
  const key = `requests:user:${await user()}`;
  const results = await Promise.all(Array.from({ length: 605 }, () => hitLimit(key, 600, 600_000)));
  expect(results.filter((over) => !over)).toHaveLength(600);
  expect(results.filter(Boolean)).toHaveLength(5);
  expect(await hitLimit(`requests:user:${await user()}`, 600, 600_000)).toBe(false);
});
