import { resetUserData } from '@/db/reset';

export async function resetDb(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url || !new URL(url).pathname.endsWith('_test')) {
    throw new Error('resetDb requires a database name ending in _test.');
  }
  await resetUserData();
}
