import { z } from 'zod';
import { browseMenu } from '@/core/browse';
import { AppError } from '@/core/errors';
import { BrowseMenuOut } from '@/core/schemas';
import { optionalUser, route } from '@/lib/http';

export const runtime = 'nodejs';
export const GET = route(async (req, context) => {
  const profile = await optionalUser(req);
  if (new URL(req.url).searchParams.size) {
    throw new AppError('INVALID_INPUT', 'Unsupported browsing parameter.', 'Open the menu without query parameters.');
  }
  const id = z.string().min(1).max(100).parse((await context.params).id);
  return Response.json(BrowseMenuOut.parse(await browseMenu(profile, id)));
});
