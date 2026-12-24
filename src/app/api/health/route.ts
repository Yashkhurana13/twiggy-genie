import { sql } from 'drizzle-orm';
import { db } from '@/db/client';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(): Promise<Response> {
  await db.execute(sql`select 1`);
  return Response.json({ ok: true });
}
