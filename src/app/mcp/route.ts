import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/server';
import { authenticate } from '@/core/auth';
import { hitLimit } from '@/core/rate-limit';
import { createServer } from '@/mcp/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

function cors(response: Response): Response {
  response.headers.set('access-control-allow-origin', '*');
  response.headers.set('access-control-allow-methods', 'POST, OPTIONS');
  response.headers.set('access-control-allow-headers', 'Authorization, Content-Type, Accept, MCP-Protocol-Version, MCP-Session-Id, Last-Event-ID');
  response.headers.set('access-control-expose-headers', 'WWW-Authenticate, Retry-After, MCP-Session-Id');
  response.headers.set('cache-control', 'no-store');
  return response;
}

export async function POST(request: Request): Promise<Response> {
  try {
    const token = /^Bearer\s+(\S+)$/i.exec(request.headers.get('authorization') ?? '')?.[1];
    const user = token ? await authenticate(token) : null;
    if (!token || !user || !['mcp', 'eval', 'internal'].includes(user.kind)) {
      return cors(Response.json({ error: { code: 'UNAUTHENTICATED', message: 'A valid bearer token is required.', next_step: 'Create an MCP or eval token.' } }, { status: 401, headers: { 'www-authenticate': 'Bearer' } }));
    }
    if (await hitLimit(`mcp:user:${user.profile.userId}`, 600, 10 * 60_000)) {
      return cors(Response.json({ error: { code: 'RATE_LIMITED', message: 'Too many MCP requests.', next_step: 'Try again in ten minutes.' } }, { status: 429, headers: { 'retry-after': '600' } }));
    }
    const server = createServer(user.profile);
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    try {
      await server.connect(transport);
      return cors(await transport.handleRequest(request, { authInfo: { token, clientId: user.profile.userId, scopes: [] } }));
    } finally {
      await server.close();
    }
  } catch {
    console.error('MCP request failed.');
    return cors(Response.json({ error: { code: 'INTERNAL_ERROR', message: 'Request could not be completed.', next_step: 'Try again shortly.' } }, { status: 500 }));
  }
}

export function GET(): Response {
  return cors(new Response(null, { status: 405, headers: { Allow: 'POST, OPTIONS' } }));
}
export const DELETE = GET;
export function OPTIONS(): Response {
  return cors(new Response(null, { status: 204 }));
}
