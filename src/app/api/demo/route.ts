import { z } from 'zod';
import { issueToken } from '@/core/auth';
import { AppError } from '@/core/errors';
import { hitLimit } from '@/core/rate-limit';
import { cleanupEvalUsers, createUser } from '@/core/users';
import { clientIp, route, sessionResponse } from '@/lib/http';

export const runtime = 'nodejs';
const input = z.strictObject({ profile: z.enum(['veg-peanut', 'jain', 'nonveg-shellfish']) });
const profiles = {
  'veg-peanut': { name: 'Vegetarian profile', diet: 'veg', allergens: ['peanut'] },
  jain: { name: 'Jain profile', diet: 'jain', allergens: [] },
  'nonveg-shellfish': { name: 'Non-vegetarian profile', diet: 'nonveg', allergens: ['shellfish'] },
} as const;

export const POST = route(async (req) => {
  if (await hitLimit(`demo:ip:${clientIp(req)}`, 60, 60 * 60_000)) {
    throw new AppError('RATE_LIMITED', 'Too many demo requests.', 'Try again in an hour.');
  }
  const { profile } = input.parse(await req.json());
  await cleanupEvalUsers();
  const demo = profiles[profile];
  const user = await createUser({
    ...demo, allergens: [...demo.allergens], city: 'Bengaluru', address_text: 'Bengaluru city centre', is_eval: true,
  });
  const token = await issueToken(user.userId, 'session', { ttlMs: 7 * 24 * 60 * 60_000 });
  return sessionResponse(token, user);
});
