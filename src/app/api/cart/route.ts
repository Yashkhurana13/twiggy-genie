import { clearCart, viewCart } from '@/core/cart';
import { CartOut } from '@/core/schemas';
import { requireUser, route } from '@/lib/http';
import { ViewArgs } from '@/mcp/tools';

export const runtime = 'nodejs';
export const GET = route(async (req) => Response.json(CartOut.parse(await viewCart(await requireUser(req)))));
export const DELETE = route(async (req) => {
  const profile = await requireUser(req);
  if (req.body) ViewArgs.parse(await req.json());
  await clearCart(profile);
  return Response.json({ ok: true });
});
