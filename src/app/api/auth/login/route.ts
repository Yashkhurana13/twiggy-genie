import { z } from 'zod';
import { issueToken, logIn } from '@/core/auth';
import { clientIp, route, sessionResponse } from '@/lib/http';

export const runtime = 'nodejs';
const input = z.strictObject({ email: z.string(), password: z.string() });

export const POST = route(async (req) => {
  const { email, password } = input.parse(await req.json());
  const user = await logIn(email, password, clientIp(req));
  const token = await issueToken(user.userId, 'session', { ttlMs: 7 * 24 * 60 * 60_000 });
  return sessionResponse(token, user);
});
