import { z } from 'zod';
import { errorFields, log, requestId, withRequestLog } from '@/lib/log';
import { authenticate } from '@/core/auth';
import { AppError, type ErrorCode } from '@/core/errors';
import { hitLimit } from '@/core/rate-limit';
import type { Profile, TokenKind } from '@/core/types';

type RouteContext = { params: Promise<Record<string, string>> };
export type RouteHandler = (req: Request, context: RouteContext) => Promise<Response>;
const cookieEndpoints = new Set(['/api/auth/signup', '/api/auth/login']);
const safeMethods = new Set(['GET', 'HEAD', 'OPTIONS']);
const statuses: Partial<Record<ErrorCode, number>> = {
  INVALID_INPUT: 400, UNAUTHENTICATED: 401, FORBIDDEN: 403, NOT_FOUND: 404, RATE_LIMITED: 429, EMAIL_TAKEN: 409,
  VOICE_UNAVAILABLE: 503, PAYLOAD_TOO_LARGE: 413, UNSUPPORTED_MEDIA_TYPE: 415,
};

function errorResponse(req: Request, code: ErrorCode | 'INTERNAL_ERROR', message: string, nextStep: string, status: number, unexpected?: ReturnType<typeof errorFields>): Response {
  const id = requestId(req);
  if (status !== 401) log(unexpected === undefined ? 'warn' : 'error', 'http.error', {
    route: '/api', ...(unexpected === undefined ? { code, status } : unexpected),
  }, id);
  return Response.json({ error: { code, message, next_step: nextStep } }, { status, headers: { 'cache-control': 'no-store', 'x-request-id': id } });
}

export function appErrorResponse(req: Request, error: AppError): Response {
  const response = errorResponse(req, error.code, error.message, error.nextStep, statuses[error.code] ?? 409);
  if (error.code === 'RATE_LIMITED') response.headers.set('retry-after', String(error.retryAfter ?? 600));
  return response;
}

function matchesOrigin(req: Request): boolean {
  const origin = req.headers.get('origin');
  if (!origin) return false;
  try {
    const parsed = new URL(origin);
    return ['http:', 'https:'].includes(parsed.protocol) && parsed.origin === origin
      && parsed.host === req.headers.get('host');
  } catch { return false; }
}

export async function optionalJson(req: Request): Promise<unknown> {
  const text = await req.text();
  return text === '' ? {} : JSON.parse(text);
}

export function route(handler: RouteHandler): RouteHandler {
  return (req, context) => withRequestLog(req, async () => {
    try {
      const url = new URL(req.url);
      const bearer = /^Bearer\s+\S+$/i.test(req.headers.get('authorization') ?? '');
      if (!safeMethods.has(req.method) && !bearer && (req.headers.has('cookie') || cookieEndpoints.has(url.pathname))
          && !matchesOrigin(req)) {
        return errorResponse(req, 'INVALID_INPUT', 'Origin does not match.', 'Send the request from this website.', 403);
      }
      const response = await handler(req, context);
      response.headers.set('cache-control', 'no-store');
      if (response.status >= 400) {
        const id = requestId(req);
        response.headers.set('x-request-id', id);
        if (response.status !== 401) log('warn', 'http.error', { route: '/api', status: response.status }, id);
      }
      return response;
    } catch (error) {
      if (error instanceof AppError) {
        return appErrorResponse(req, error);
      }
      if (error instanceof z.ZodError || error instanceof SyntaxError) {
        return errorResponse(req, 'INVALID_INPUT', 'Invalid request.', 'Check the JSON body and supported fields.', 400);
      }
      return errorResponse(req, 'INTERNAL_ERROR', 'Request could not be completed.', 'Try again shortly.', 500, errorFields(error));
    }
  });
}

export function requestToken(req: Request, allowBearer = true): string {
  const authorization = req.headers.get('authorization');
  if (authorization !== null) {
    const match = /^Bearer\s+(\S+)$/i.exec(authorization);
    if (!allowBearer || !match) throw new AppError('UNAUTHENTICATED', 'Invalid credentials.', 'Log in or provide a valid bearer token.');
    return match[1];
  }
  return sessionToken(req);
}

function sessionToken(req: Request): string {
  const cookies = req.headers.get('cookie')?.split(';').map((part) => part.trim()) ?? [];
  const value = cookies.find((part) => part.startsWith('twg_session='))?.slice('twg_session='.length);
  if (!value) throw new AppError('UNAUTHENTICATED', 'Sign in to continue.', 'Log in or provide a bearer token.');
  try { return decodeURIComponent(value); }
  catch { throw new AppError('UNAUTHENTICATED', 'Invalid session.', 'Log in again.'); }
}

export async function checkUserLimit(userId: string): Promise<void> {
  if (await hitLimit(`requests:user:${userId}`, 600, 10 * 60_000)) {
    throw new AppError('RATE_LIMITED', 'Too many requests.', 'Try again in ten minutes.', undefined, 600);
  }
}

export async function requireUser(req: Request, opts?: { allowBearer?: boolean; allowedKinds?: readonly TokenKind[] }): Promise<Profile> {
  const token = requestToken(req, opts?.allowBearer ?? true);
  const user = await authenticate(token);
  if (!user) throw new AppError('UNAUTHENTICATED', 'Session or token is invalid or expired.', 'Log in or create a new token.');
  await checkUserLimit(user.profile.userId);
  if (!(opts?.allowedKinds ?? ['session']).some((kind) => kind === user.kind)) {
    throw new AppError('FORBIDDEN', 'This token cannot perform that action.', 'Sign in on the website to continue.');
  }
  return user.profile;
}

// Public browsing accepts website sessions only; invalid credentials remain guests.
export async function optionalUser(req: Request): Promise<Profile | null> {
  let token: string | undefined;
  try { token = sessionToken(req); }
  catch (error) {
    if (!(error instanceof AppError) || error.code !== 'UNAUTHENTICATED') throw error;
  }
  const user = token ? await authenticate(token) : null;
  if (user?.kind === 'session') {
    await checkUserLimit(user.profile.userId);
    return user.profile;
  }
  if (await hitLimit(`browse:ip:${clientIp(req)}`, 300, 10 * 60_000)) {
    throw new AppError('RATE_LIMITED', 'Too many requests.', 'Try again in ten minutes.', undefined, 600);
  }
  return null;
}

export function clientIp(req: Request): string {
  return req.headers.get('x-forwarded-for')?.split(',')[0].trim() || 'unknown';
}

export function sessionResponse(token: string, body: unknown, status = 200): Response {
  return Response.json(body, {
    status,
    headers: { 'set-cookie': `twg_session=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${7 * 24 * 60 * 60}` },
  });
}
