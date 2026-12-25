import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/server';
import { errorFields, log, requestId, withRequestLog } from '@/lib/log';
import { authenticate } from '@/core/auth';
import { AppError } from '@/core/errors';
import { checkUserLimit } from '@/lib/http';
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

export function POST(request: Request): Promise<Response> {
  return withRequestLog(request, () => handlePost(request));
}

async function handlePost(request: Request): Promise<Response> {
  const id = requestId(request);
  const respond = (response: Response) => {
    response.headers.set('x-request-id', id);
    if (response.status >= 400 && response.status < 500 && response.status !== 401) log('warn', 'mcp.error', { route: '/mcp', status: response.status }, id);
    return cors(response);
  };
  try {
    const token = /^Bearer\s+(\S+)$/i.exec(request.headers.get('authorization') ?? '')?.[1];
    const user = token ? await authenticate(token) : null;
    if (!token || !user || !['mcp', 'eval', 'internal'].includes(user.kind)) {
      return respond(Response.json({ error: { code: 'UNAUTHENTICATED', message: 'A valid bearer token is required.', next_step: 'Create an MCP or eval token.' } }, { status: 401, headers: { 'www-authenticate': 'Bearer' } }));
    }
    await checkUserLimit(user.profile.userId);
    const server = createServer(user.profile, id);
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    try {
      await server.connect(transport);
      return respond(await transport.handleRequest(request, { authInfo: { token, clientId: user.profile.userId, scopes: [] } }));
    } finally {
      await server.close();
    }
  } catch (error) {
    if (error instanceof AppError && error.code === 'RATE_LIMITED') {
      return respond(Response.json({ error: { code: error.code, message: error.message, next_step: error.nextStep } }, { status: 429, headers: { 'retry-after': String(error.retryAfter ?? 600) } }));
    }
    log('error', 'mcp.error', { route: '/mcp', ...errorFields(error) }, id);
    return respond(Response.json({ error: { code: 'INTERNAL_ERROR', message: 'Request could not be completed.', next_step: 'Try again shortly.' } }, { status: 500 }));
  }
}

export function GET(): Response {
  return cors(new Response(null, { status: 405, headers: { Allow: 'POST, OPTIONS' } }));
}
export const DELETE = GET;
export function OPTIONS(): Response {
  return cors(new Response(null, { status: 204 }));
}
