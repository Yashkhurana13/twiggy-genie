import { createHash } from 'node:crypto';
import { scheduleMemory } from '@/genie/schedule-memory';
import { and, eq } from 'drizzle-orm';
import { db } from '@/db/client';
import { accessTokens } from '@/db/schema';
import { clientIp, requestToken, requireUser, route } from '@/lib/http';
import { closeSession, summarisePending } from '@/genie/memory';

export const runtime = 'nodejs';
export const maxDuration = 60;
export const POST = route(async (req) => {
  const profile = await requireUser(req);
  try { await closeSession(profile.userId); } catch { /* Logout must still revoke the session. */ }
  const ip = clientIp(req);
  scheduleMemory(() => summarisePending(profile.userId, { ip }));
  const hash = createHash('sha256').update(requestToken(req)).digest('hex');
  await db.update(accessTokens).set({ revoked_at: new Date() })
    .where(and(eq(accessTokens.user_id, profile.userId), eq(accessTokens.token_hash, hash)));
  return Response.json({ ok: true }, {
    headers: { 'set-cookie': 'twg_session=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0' },
  });
});
