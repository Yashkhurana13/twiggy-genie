import { TOKEN_KINDS } from '@/core/types';
import { updateCartItem } from '@/core/cart';
import { CartOut } from '@/core/schemas';
import { requireUser, route } from '@/lib/http';
import { UpdateArgs } from '@/mcp/tools';

export const runtime = 'nodejs';
const body = UpdateArgs.omit({ dish_id: true });
export const PATCH = route(async (req, context) => {
  const profile = await requireUser(req, { allowedKinds: TOKEN_KINDS });
  const input = body.parse(await req.json());
  const dish_id = UpdateArgs.shape.dish_id.parse((await context?.params)?.dishId);
  return Response.json(CartOut.parse(await updateCartItem(profile, { ...input, dish_id })));
});
