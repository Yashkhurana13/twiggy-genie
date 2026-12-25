import { issueToken, signUp } from '@/core/auth';
import { DEMO_ACCOUNT } from '@/core/demo-account';
import { AppError } from '@/core/errors';
import { hitLimit } from '@/core/rate-limit';
import { signUpSchema } from '@/core/users';
import { clientIp, route, sessionResponse } from '@/lib/http';

export const runtime = 'nodejs';
export const POST = route(async (req) => {
  if (await hitLimit(`signup:ip:${clientIp(req)}`, 60, 60 * 60_000)) {
    throw new AppError('RATE_LIMITED', 'Too many signup requests.', 'Try again in an hour.');
  }
  const body = await req.json();
  const parsed = signUpSchema.safeParse(body);
  if (parsed.success && parsed.data.email === DEMO_ACCOUNT.email) {
    throw new AppError('EMAIL_TAKEN', 'Email is already registered.', 'Log in or use another email.');
  }
  const user = await signUp(body);
  const token = await issueToken(user.userId, 'session', { ttlMs: 7 * 24 * 60 * 60_000 });
  return sessionResponse(token, user, 201);
});
