import { previewOrder } from '@/core/checkout';
import { PreviewOut } from '@/core/schemas';
import { requireUser, route } from '@/lib/http';
import { PreviewArgs } from '@/mcp/tools';

export const runtime = 'nodejs';
export const POST = route(async (req) => {
  const profile = await requireUser(req);
  const input = req.body ? await req.json() : {};
  return Response.json(PreviewOut.parse(await previewOrder(profile, PreviewArgs.parse(input))));
});
