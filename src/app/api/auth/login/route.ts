import { z } from 'zod';
import { issueToken, logIn } from '@/core/auth';
import { DEMO_ACCOUNT } from '@/core/demo-account';
import { AppError } from '@/core/errors';
import { hitLimit } from '@/core/rate-limit';
import { cleanupEvalUsers, createUser } from '@/core/users';
import { clientIp, route, sessionResponse } from '@/lib/http';

export const runtime = 'nodejs';
const input = z.strictObject({ email: z.string(), password: z.string() });

export const POST = route(async (req) => {
  const { email, password } = input.parse(await req.json());
  if (email.trim().toLowerCase() === DEMO_ACCOUNT.email && password === DEMO_ACCOUNT.password) {
    if (await hitLimit(`demo:ip:${clientIp(req)}`, 60, 60 * 60_000)) {
      throw new AppError('RATE_LIMITED', 'Too many login requests.', 'Try again in an hour.');
    }
    await cleanupEvalUsers();
    const user = await createUser({
      name: 'Demo customer', diet: 'nonveg', allergens: ['peanut'], city: 'Bengaluru',
      address_text: 'Bengaluru city centre', is_eval: true,
    });
    const token = await issueToken(user.userId, 'session', { ttlMs: 7 * 24 * 60 * 60_000 });
    return sessionResponse(token, user);
  }
  // Incorrect public credentials use the same password work and limits as every failed login.
  const user = await logIn(email, password, clientIp(req));
  const token = await issueToken(user.userId, 'session', { ttlMs: 7 * 24 * 60 * 60_000 });
  return sessionResponse(token, user);
});
