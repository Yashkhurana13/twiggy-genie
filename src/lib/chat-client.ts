import { z } from 'zod';
import { CartOut, DishOut, OrderOut, PreviewOut, RestaurantOut } from '@/core/schemas';
import type { accessTokens } from '@/db/schema';
import type { GenieEvent } from '@/genie/events';

export type { VisibleConversation } from '@/genie/conversation';
export type Turn = { text?: string; bill?: string; action?: 'confirm' | 'reject'; choose_dish_id?: string; via: 'typed' | 'voice' };
const eventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('tool_start'), id: z.string(), label: z.string() }),
  z.object({ type: z.literal('tool_end'), id: z.string(), label: z.string(), ok: z.boolean(), detail: z.unknown() }),
  z.object({ type: z.literal('text'), text: z.string() }),
  z.object({ type: z.literal('options'), options: z.array(z.object({ dish: DishOut, restaurant: RestaurantOut, eta_minutes: z.number(), reason: z.string() })) }),
  z.object({ type: z.literal('question'), question: z.string(), choices: z.array(z.string()) }),
  z.object({ type: z.literal('preview'), preview: PreviewOut, stage: z.enum(['first', 'second']), bill: z.string() }),
  z.object({ type: z.literal('cart'), cart: CartOut }),
  z.object({ type: z.literal('order'), order: OrderOut }),
  z.object({ type: z.literal('mode'), mode: z.enum(['ai', 'basic']), model: z.string().nullable() }),
  z.object({ type: z.literal('error'), message: z.string() }),
  z.object({ type: z.literal('done') }),
]);

type TokenRow = typeof accessTokens.$inferSelect;
export type McpToken = Pick<TokenRow, 'id' | 'label'> & { expires_at: string; revoked_at: string | null };
export class ApiError extends Error {
  constructor(message: string, public status: number, public code?: string) { super(message); }
}
export const requiresSignIn = (error: unknown) => error instanceof ApiError && error.status === 401;
async function responseError(response: Response, fallback: string): Promise<ApiError> {
  const body = await response.json().catch(() => null);
  const message = typeof body?.error?.message === 'string' ? body.error.message : '';
  const next = typeof body?.error?.next_step === 'string' ? body.error.next_step : '';
  return new ApiError(message ? [message, next].filter(Boolean).join(' ') : fallback, response.status, typeof body?.error?.code === 'string' ? body.error.code : undefined);
}
export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, { ...init, headers: { ...(init?.body ? { 'Content-Type': 'application/json' } : {}), ...init?.headers } });
  if (!response.ok) throw await responseError(response, "Couldn't complete that request. Try again.");
  if (typeof window !== 'undefined' && init?.method && ((path.startsWith('/api/auth/') || path === '/api/demo') || (path === '/api/me' && init.method === 'PATCH'))) {
    window.dispatchEvent(new Event('twiggy:identity'));
    if (typeof window.BroadcastChannel === 'function') {
      const channel = new window.BroadcastChannel('twiggy:identity');
      channel.postMessage(null); channel.close();
    }
  }
  return response.status === 204 ? undefined as T : response.json();
}

export async function* streamTurn(input: Turn, options: { signal?: AbortSignal; mock?: boolean } = {}): AsyncGenerator<GenieEvent> {
  if (process.env.NODE_ENV === 'development' && options.mock) {
    const { mockTurn } = await import('@/components/mock-genie');
    yield* mockTurn(input, options.signal);
    return;
  }
  const response = await fetch('/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' }, body: JSON.stringify(input), signal: options.signal });
  if (!response.ok) throw await responseError(response, "Genie couldn't reply. Try again.");
  if (!response.body) throw new Error('The reply was interrupted. Please try again.');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let data: string[] = [];
  try {
    while (true) {
      const { value, done } = await reader.read();
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      let newline: number;
      while ((newline = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, newline).replace(/\r$/, '');
        buffer = buffer.slice(newline + 1);
        if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
        if (line === '' && data.length) {
          let event: GenieEvent;
          try { event = eventSchema.parse(JSON.parse(data.join('\n'))); }
          catch { throw new Error('Genie sent an unreadable reply. Please try again.'); }
          data = [];
          yield event;
          if (event.type === 'done') return;
        }
      }
      if (done) throw new Error('The reply was interrupted. Please try again.');
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export const rupees = (value: number) => `₹${value.toLocaleString('en-IN')}`;
export const statusLabel = (value: string) => value.toLowerCase().replaceAll('_', ' ').replace(/^./, c => c.toUpperCase());
