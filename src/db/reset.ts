import { pathToFileURL } from 'node:url';
import { sql } from 'drizzle-orm';
import { db, pool } from './client';

export async function resetUserData(): Promise<void> {
  await db.execute(sql`TRUNCATE TABLE users, usage_counters CASCADE`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { await resetUserData(); console.log('User data cleared; catalogue retained.'); }
  catch { console.error('Database reset failed. Check DATABASE_URL and Postgres.'); process.exitCode = 1; }
  finally { await pool.end(); }
}
