import { sql } from 'drizzle-orm';
import { db } from '@/db/client';
import { errorFields, log, requestId } from '@/lib/log';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request): Promise<Response> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      db.execute(sql`select 1`),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new DOMException('Health deadline exceeded', 'TimeoutError')), 3000);
      }),
    ]);
    return Response.json({ ok: true }, { headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    const id = requestId(request);
    log('error', 'health.error', { route: '/api/health', ...errorFields(error) }, id);
    return Response.json({ ok: false }, { status: 503, headers: { 'cache-control': 'no-store', 'x-request-id': id } });
  } finally { clearTimeout(timer); }
}
