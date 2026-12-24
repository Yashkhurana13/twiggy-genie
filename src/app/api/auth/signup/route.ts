import { issueToken, signUp } from '@/core/auth';
import { route, sessionResponse } from '@/lib/http';

export const runtime = 'nodejs';
export const POST = route(async (req) => {
  const user = await signUp(await req.json());
  const token = await issueToken(user.userId, 'session', { ttlMs: 7 * 24 * 60 * 60_000 });
  return sessionResponse(token, user, 201);
});
