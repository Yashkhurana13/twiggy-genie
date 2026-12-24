import { z } from 'zod';
import { issueToken, logIn } from '@/core/auth';
import { AppError } from '@/core/errors';
import { hitLimit } from '@/core/rate-limit';
import { clientIp, route, sessionResponse } from '@/lib/http';

export const runtime = 'nodejs';
const input = z.strictObject({ email: z.string(), password: z.string() });

export const POST = route(async (req) => {
  if (await hitLimit(`login:ip:${clientIp(req)}`, 10, 15 * 60_000)) {
    throw new AppError('RATE_LIMITED', 'Too many login attempts.', 'Try again in 15 minutes.');
  }
  const { email, password } = input.parse(await req.json());
  const user = await logIn(email, password);
  const token = await issueToken(user.userId, 'session', { ttlMs: 7 * 24 * 60 * 60_000 });
  return sessionResponse(token, user);
});
