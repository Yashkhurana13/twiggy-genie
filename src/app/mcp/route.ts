import { timingSafeEqual } from 'node:crypto';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/server';
import { createSpikeServer } from '@/mcp/spike';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function acceptsToken(request: Request): string | null {
  const expected = process.env.MCP_SPIKE_TOKEN;
  const header = request.headers.get('authorization');
  const match = header?.match(/^Bearer (\S+)$/i);
  if (!expected || !match) return null;
  const actualBytes = Buffer.from(match[1]);
  const expectedBytes = Buffer.from(expected);
  return actualBytes.length === expectedBytes.length && timingSafeEqual(actualBytes, expectedBytes) ? match[1] : null;
}

export async function POST(request: Request): Promise<Response> {
  // Task 3/5 replaces this isolated spike credential with the database authenticator.
  const token = acceptsToken(request);
  if (!token) return Response.json({ error: 'Unauthenticated' }, { status: 401 });
  const server = createSpikeServer();
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  try {
    await server.connect(transport);
    return await transport.handleRequest(request, { authInfo: { token, clientId: 'foundation-spike', scopes: [] } });
  } finally {
    await server.close();
  }
}

export function GET(): Response {
  return new Response(null, { status: 405, headers: { Allow: 'POST' } });
}
export const DELETE = GET;
