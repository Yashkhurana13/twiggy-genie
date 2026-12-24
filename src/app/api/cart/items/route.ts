import { TOKEN_KINDS } from '@/core/types';
import { addToCart } from '@/core/cart';
import { CartOut } from '@/core/schemas';
import { requireUser, route } from '@/lib/http';
import { AddArgs } from '@/mcp/tools';

export const runtime = 'nodejs';
export const POST = route(async (req) => {
  const profile = await requireUser(req, { allowedKinds: TOKEN_KINDS });
  return Response.json(CartOut.parse(await addToCart(profile, AddArgs.parse(await req.json()))));
});
