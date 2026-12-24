import { TOKEN_KINDS } from '@/core/types';
import { previewOrder } from '@/core/checkout';
import { PreviewOut } from '@/core/schemas';
import { optionalJson, requireUser, route } from '@/lib/http';
import { PreviewArgs } from '@/mcp/tools';

export const runtime = 'nodejs';
export const POST = route(async (req) => {
  const profile = await requireUser(req, { allowedKinds: TOKEN_KINDS });
  const input = await optionalJson(req);
  return Response.json(PreviewOut.parse(await previewOrder(profile, PreviewArgs.parse(input))));
});
