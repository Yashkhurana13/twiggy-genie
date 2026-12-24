import { trackOrder } from '@/core/orders';
import { OrderOut } from '@/core/schemas';
import { requireUser, route } from '@/lib/http';
import { CancelArgs } from '@/mcp/tools';

export const runtime = 'nodejs';
export const GET = route(async (req, context) => {
  const profile = await requireUser(req);
  const { order_id } = CancelArgs.parse({ order_id: (await context?.params)?.id });
  return Response.json(OrderOut.parse(await trackOrder(profile, order_id)));
});
