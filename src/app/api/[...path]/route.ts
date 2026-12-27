import { AppError } from '@/core/errors';
import { appErrorResponse } from '@/lib/http';

export function GET(req: Request): Response {
  return appErrorResponse(req, new AppError('NOT_FOUND', 'API endpoint not found.', 'Check the API address and try again.'));
}

export function HEAD(req: Request): Response {
  const response = GET(req);
  return new Response(null, { status: response.status, headers: response.headers });
}

export const POST = GET;
export const PUT = GET;
export const PATCH = GET;
export const DELETE = GET;
export const OPTIONS = GET;
