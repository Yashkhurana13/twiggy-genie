import { TOKEN_KINDS } from '@/core/types';
import { updateProfile } from '@/core/users';
import { requireUser, route } from '@/lib/http';

export const runtime = 'nodejs';
export const GET = route(async (req) => Response.json(await requireUser(req, { allowedKinds: TOKEN_KINDS })));
export const PATCH = route(async (req) => {
  const profile = await requireUser(req);
  return Response.json(await updateProfile(profile, await req.json()));
});
