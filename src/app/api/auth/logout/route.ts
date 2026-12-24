import { createHash } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { db } from '@/db/client';
import { accessTokens } from '@/db/schema';
import { requestToken, requireUser, route } from '@/lib/http';

export const runtime = 'nodejs';
export const POST = route(async (req) => {
  const profile = await requireUser(req);
  const hash = createHash('sha256').update(requestToken(req)).digest('hex');
  await db.update(accessTokens).set({ revoked_at: new Date() })
    .where(and(eq(accessTokens.user_id, profile.userId), eq(accessTokens.token_hash, hash)));
  return Response.json({ ok: true }, {
    headers: { 'set-cookie': 'twg_session=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0' },
  });
});
