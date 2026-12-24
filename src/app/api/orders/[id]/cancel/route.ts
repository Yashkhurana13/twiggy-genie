import { cancelOrder } from '@/core/orders';
import { OrderOut } from '@/core/schemas';
import { optionalJson, requireUser, route } from '@/lib/http';
import { CancelArgs, ViewArgs } from '@/mcp/tools';

export const runtime = 'nodejs';
export const POST = route(async (req, context) => {
  const profile = await requireUser(req);
  ViewArgs.parse(await optionalJson(req));
  const { order_id } = CancelArgs.parse({ order_id: (await context?.params)?.id });
  return Response.json(OrderOut.parse(await cancelOrder(profile, order_id)));
});
