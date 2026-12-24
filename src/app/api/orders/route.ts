import { TOKEN_KINDS } from '@/core/types';
import { OrderOut } from '@/core/schemas';
import { placeOrder } from '@/core/checkout';
import { listOrders } from '@/core/orders';
import { requireUser, route } from '@/lib/http';
import { PlaceArgs } from '@/mcp/tools';

export const runtime = 'nodejs';
export const GET = route(async (req) => Response.json(OrderOut.array().parse(await listOrders(await requireUser(req, { allowedKinds: TOKEN_KINDS })))));
export const POST = route(async (req) => {
  const profile = await requireUser(req, { allowedKinds: TOKEN_KINDS });
  return Response.json(OrderOut.parse(await placeOrder(profile, PlaceArgs.parse(await req.json()))), { status: 201 });
});
