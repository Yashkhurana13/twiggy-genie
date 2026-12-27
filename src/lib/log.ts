import { AsyncLocalStorage } from 'node:async_hooks';
import { z } from 'zod';
import type { ErrorCode } from '@/core/errors';

const events = z.enum(['http.error', 'mcp.error', 'mcp.tool.error', 'order_stream.error', 'order_stream.release.error', 'model.error', 'health.error', 'voice.error']);
const levels = z.enum(['info', 'warn', 'error']);
const errorNames = z.enum(['Error', 'TypeError', 'RangeError', 'SyntaxError', 'ReferenceError', 'URIError', 'AggregateError', 'AbortError', 'TimeoutError', 'AppError', 'ZodError', 'DatabaseError', 'error', 'DrizzleQueryError', 'AI_APICallError', 'UnknownError']);
const databaseCode = z.string().regex(/^(?:[0-9][0-9A-Z]|F0|HV|P0|XX)[0-9A-Z]{3}$/).brand<'DatabaseCode'>();
// Record makes a new ErrorCode a compile error until it is explicitly allowlisted.
const codes = z.union([z.enum({
  INVALID_INPUT: 'INVALID_INPUT',
  UNAUTHENTICATED: 'UNAUTHENTICATED',
  FORBIDDEN: 'FORBIDDEN',
  NOT_FOUND: 'NOT_FOUND',
  RATE_LIMITED: 'RATE_LIMITED',
  EMAIL_TAKEN: 'EMAIL_TAKEN',
  VOICE_UNAVAILABLE: 'VOICE_UNAVAILABLE',
  PAYLOAD_TOO_LARGE: 'PAYLOAD_TOO_LARGE',
  UNSUPPORTED_MEDIA_TYPE: 'UNSUPPORTED_MEDIA_TYPE',
  DIET_BLOCKED: 'DIET_BLOCKED',
  ALLERGEN_BLOCKED: 'ALLERGEN_BLOCKED',
  RESTAURANT_CLOSED: 'RESTAURANT_CLOSED',
  OUT_OF_DELIVERY_AREA: 'OUT_OF_DELIVERY_AREA',
  CART_EMPTY: 'CART_EMPTY',
  CART_HAS_OTHER_RESTAURANT: 'CART_HAS_OTHER_RESTAURANT',
  CART_ITEMS_CONFLICT: 'CART_ITEMS_CONFLICT',
  QUANTITY_LIMIT: 'QUANTITY_LIMIT',
  OVER_MAX_TOTAL: 'OVER_MAX_TOTAL',
  CONFIRMATION_INVALID: 'CONFIRMATION_INVALID',
  CONFIRMATION_EXPIRED: 'CONFIRMATION_EXPIRED',
  CONFIRMATION_USED: 'CONFIRMATION_USED',
  CART_CHANGED: 'CART_CHANGED',
  ACKNOWLEDGEMENT_REQUIRED: 'ACKNOWLEDGEMENT_REQUIRED',
  CANNOT_CANCEL: 'CANNOT_CANCEL',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
} as const satisfies Record<ErrorCode | 'INTERNAL_ERROR', string>), databaseCode]);
const models = z.enum(['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'openai/gpt-oss-120b', 'qwen/qwen3.8-27b', 'openai/gpt-oss-20b', 'whisper-large-v3', 'whisper-large-v3-turbo', 'gemini-3.8-flash-lite-tts', 'gemini-3.8-flash-tts', 'gemini-3.1-flash-tts-preview', 'gemini-4-live', 'other']);
const providers = z.enum(['google', 'gemini', 'groq', 'openrouter']);
const fieldsSchema = z.strictObject({
  provider: providers.optional(), model: models.optional(),
  status: z.union([z.number().int().min(100).max(599), errorNames]).optional(),
  code: codes.optional(), duration: z.number().finite().nonnegative().optional(),
  route: z.enum(['/api', '/api/health', '/mcp', '/api/orders/[id]/events']).optional(),
});
type Fields = z.infer<typeof fieldsSchema>;
declare const requestIdBrand: unique symbol;
export type RequestId = string & { readonly [requestIdBrand]: true };
const vercelId = /^[a-z0-9]{2,12}(?:::[a-z0-9]{2,12})?::[a-z0-9]{5,64}-[0-9]{10,16}-[a-zA-Z0-9]{8,64}$/;
const idSchema = z.union([z.uuid(), z.string().regex(vercelId)]);
const ids = new WeakMap<Request, RequestId>();
const context = new AsyncLocalStorage<RequestId>();

export function withRequestLog<T>(request: Request, work: () => T): T {
  return context.run(requestId(request), work);
}

export function requestId(request: Request): RequestId {
  let id = ids.get(request);
  if (!id) {
    const incoming = request.headers.get('x-vercel-id') ?? '';
    id = (vercelId.test(incoming) ? incoming : crypto.randomUUID()) as RequestId;
    ids.set(request, id);
  }
  return id;
}

/** Closed values; replace invalid production entries without serializing their input. */
export function log(level: z.infer<typeof levels>, event: z.infer<typeof events>, fields: Fields = {}, id?: RequestId): void {
  try {
    const currentId = id ?? context.getStore();
    const record = {
      level: levels.parse(level), event: events.parse(event),
      ...(currentId === undefined ? {} : { request_id: idSchema.parse(currentId) }),
      ...fieldsSchema.parse(fields),
    };
    console[record.level](JSON.stringify(record));
  } catch (error) {
    if (process.env.NODE_ENV !== 'production') throw error;
    try { console.error(JSON.stringify({ level: 'error', event: 'http.error', code: 'INTERNAL_ERROR' })); }
    catch { /* A failed log sink must never fail a response. */ }
  }
}

/** Never send errors, messages, stacks, SQL or arbitrary names to the logger. */
export function errorFields(error: unknown): Fields {
  const record = error && typeof error === 'object' ? error as Record<string, unknown> : {};
  const name = errorNames.safeParse(record.name);
  const fields: Fields = { status: name.success ? name.data : 'UnknownError' };
  let current: unknown = record;
  for (let depth = 0; current && typeof current === 'object' && depth < 5; depth++) {
    const value = current as Record<string, unknown>;
    const code = codes.safeParse(value.code);
    if (code.success) { fields.code = code.data; break; }
    current = value.cause;
  }
  return fields;
}

export function modelFields(id: string): Fields {
  const separator = id.indexOf(':');
  const provider = providers.safeParse(id.slice(0, separator));
  const model = models.safeParse(id.slice(separator + 1));
  return { ...(provider.success ? { provider: provider.data } : {}), model: model.success ? model.data : 'other' };
}
