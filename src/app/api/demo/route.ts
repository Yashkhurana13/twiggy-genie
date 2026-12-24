import { z } from 'zod';
import { issueToken } from '@/core/auth';
import { createUser } from '@/core/users';
import { route, sessionResponse } from '@/lib/http';

export const runtime = 'nodejs';
const input = z.strictObject({ profile: z.enum(['veg-peanut', 'jain', 'nonveg-shellfish']) });
const profiles = {
  'veg-peanut': { name: 'Vegetarian demo', diet: 'veg', allergens: ['peanut'] },
  jain: { name: 'Jain demo', diet: 'jain', allergens: [] },
  'nonveg-shellfish': { name: 'Non-vegetarian demo', diet: 'nonveg', allergens: ['shellfish'] },
} as const;

export const POST = route(async (req) => {
  const { profile } = input.parse(await req.json());
  const demo = profiles[profile];
  const user = await createUser({
    ...demo, allergens: [...demo.allergens], city: 'Bengaluru', address_text: 'Bengaluru city centre', is_eval: true,
  });
  const token = await issueToken(user.userId, 'session', { ttlMs: 7 * 24 * 60 * 60_000 });
  return sessionResponse(token, user);
});
