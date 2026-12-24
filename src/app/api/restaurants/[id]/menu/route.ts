import { TOKEN_KINDS } from '@/core/types';
import { getMenu, MenuOut } from '@/core/catalogue';
import { requireUser, route } from '@/lib/http';
import { MenuArgs } from '@/mcp/tools';

export const runtime = 'nodejs';
export const GET = route(async (req, context) => {
  const profile = await requireUser(req, { allowedKinds: TOKEN_KINDS });
  const { restaurant_id } = MenuArgs.parse({ restaurant_id: (await context?.params)?.id });
  return Response.json(MenuOut.parse(await getMenu(profile, restaurant_id)));
});
