import { AppError } from '@/core/errors';
import { hitLimit } from '@/core/rate-limit';
import { createEvalUser } from '@/core/users';
import { clientIp, route } from '@/lib/http';

export const runtime = 'nodejs';
export const POST = route(async (req) => {
  if (await hitLimit(`eval:ip:${clientIp(req)}`, 300, 60 * 60_000)) {
    throw new AppError('RATE_LIMITED', 'Too many eval token requests.', 'Try again in an hour.');
  }
  return Response.json({ token: await createEvalUser(await req.json()) });
});
