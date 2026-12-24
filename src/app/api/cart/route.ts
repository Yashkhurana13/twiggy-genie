import { TOKEN_KINDS } from '@/core/types';
import { clearCart, viewCart } from '@/core/cart';
import { CartOut } from '@/core/schemas';
import { optionalJson, requireUser, route } from '@/lib/http';
import { ViewArgs } from '@/mcp/tools';

export const runtime = 'nodejs';
export const GET = route(async (req) => Response.json(CartOut.parse(await viewCart(await requireUser(req, { allowedKinds: TOKEN_KINDS })))));
export const DELETE = route(async (req) => {
  const profile = await requireUser(req, { allowedKinds: TOKEN_KINDS });
  ViewArgs.parse(await optionalJson(req));
  await clearCart(profile);
  return Response.json({ ok: true });
});
