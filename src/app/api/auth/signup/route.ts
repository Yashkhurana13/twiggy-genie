import { issueToken, signUp } from '@/core/auth';
import { AppError } from '@/core/errors';
import { hitLimit } from '@/core/rate-limit';
import { clientIp, route, sessionResponse } from '@/lib/http';

export const runtime = 'nodejs';
export const POST = route(async (req) => {
  if (await hitLimit(`signup:ip:${clientIp(req)}`, 60, 60 * 60_000)) {
    throw new AppError('RATE_LIMITED', 'Too many signup requests.', 'Try again in an hour.');
  }
  const user = await signUp(await req.json());
  const token = await issueToken(user.userId, 'session', { ttlMs: 7 * 24 * 60 * 60_000 });
  return sessionResponse(token, user, 201);
});
