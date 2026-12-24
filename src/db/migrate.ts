import { pathToFileURL } from 'node:url';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { db, pool } from './client';

export async function migrateDb(): Promise<void> {
  await migrate(db, { migrationsFolder: 'drizzle' });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { await migrateDb(); console.log('Database migrations applied.'); }
  catch { console.error('Database migration failed. Check DATABASE_URL and Postgres.'); process.exitCode = 1; }
  finally { await pool.end(); }
}
