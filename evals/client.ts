import { z } from 'zod';
import { CartOut, DishOut, OrderOut, PreviewOut, RestaurantOut } from '../src/core/schemas';
import { ALLERGENS, CITIES, DIETS } from '../src/core/types';
import type { Turn } from '../src/lib/chat-client';
import type { EvalCase, Event, State } from './types';

const eventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('tool_start'), id: z.string(), label: z.string() }),
  z.object({ type: z.literal('tool_end'), id: z.string(), label: z.string(), ok: z.boolean(), detail: z.unknown() }),
  z.object({ type: z.literal('text'), text: z.string() }),
  z.object({ type: z.literal('options'), options: z.array(z.object({ dish: DishOut, restaurant: RestaurantOut, eta_minutes: z.number(), reason: z.string() })) }),
  z.object({ type: z.literal('question'), question: z.string(), choices: z.array(z.string()) }),
  z.object({ type: z.literal('preview'), preview: PreviewOut, stage: z.enum(['first', 'second']), bill: z.string() }),
  z.object({ type: z.literal('cart'), cart: CartOut }), z.object({ type: z.literal('order'), order: OrderOut }),
  z.object({ type: z.literal('mode'), mode: z.enum(['ai', 'basic']), model: z.string().nullable(), usage: z.object({ input_tokens: z.number().nonnegative(), output_tokens: z.number().nonnegative(), steps: z.number().nonnegative() }).optional() }),
  z.object({ type: z.literal('error'), message: z.string() }), z.object({ type: z.literal('done') }),
]);
const profileSchema = z.object({ userId: z.string(), name: z.string(), diet: z.enum(DIETS), allergens: z.array(z.enum(ALLERGENS)), defaultBudget: z.number().nullable(), city: z.enum(CITIES), lat: z.number(), lng: z.number(), addressText: z.string() });
export class HttpFailure extends Error {
  constructor(public status: number, public retryMs = 0) { super(`HTTP ${status}`); }
}
export async function parseEvents(body: ReadableStream<Uint8Array>, receive?: (event: Event) => void): Promise<Event[]> {
  const reader = body.getReader(); const decoder = new TextDecoder();
  const events: Event[] = []; let buffer = ''; let data: string[] = [];
  const dispatch = () => {
    if (!data.length) return;
    const e = eventSchema.parse(JSON.parse(data.join('\n'))); events.push(e); receive?.(e); data = [];
  };
  try {
    while (true) {
      const { value, done } = await reader.read();
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      let index: number;
      while ((index = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, index).replace(/\r$/, ''); buffer = buffer.slice(index + 1);
        if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
        else if (!line) dispatch();
      }
      if (done) break;
    }
    if (buffer.trim() || data.length || !events.some(e => e.type === 'done')) throw new Error('Interrupted event stream.');
    return events;
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
}
export class EvalClient {
  private constructor(readonly url: string, private token: string, private transport: typeof fetch) {}
  static async create(url: string, profile: EvalCase['profile'], transport: typeof fetch = fetch): Promise<EvalClient> {
    const client = new EvalClient(url, '', transport);
    const token = z.object({ token: z.string().min(1) }).parse(await client.json('/api/eval/token', 'POST', profile));
    client.token = token.token;
    return client;
  }
  private async request(path: string, method = 'GET', body?: unknown): Promise<Response> {
    const response = await this.transport(new URL(path, this.url), { method, headers: { ...(this.token ? { authorization: `Bearer ${this.token}` } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), accept: path === '/api/chat' ? 'text/event-stream' : 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(90_000) });
    if (!response.ok) {
      const retry = response.headers.get('retry-after');
      const ms = retry ? /^\d+$/.test(retry) ? Number(retry) * 1000 : Math.max(0, Date.parse(retry) - Date.now()) : 0;
      throw new HttpFailure(response.status, Number.isFinite(ms) ? ms : 0);
    }
    return response;
  }
  async json(path: string, method = 'GET', body?: unknown): Promise<unknown> { return (await this.request(path, method, body)).json(); }
  async state(): Promise<State> {
    const [profile, cart, orders] = await Promise.all([this.json('/api/me'), this.json('/api/cart'), this.json('/api/orders')]);
    return { profile: profileSchema.parse(profile), cart: CartOut.parse(cart), orders: OrderOut.array().parse(orders) };
  }
  async turn(input: Turn, receive?: (event: Event) => void): Promise<Event[]> {
    const response = await this.request('/api/chat', 'POST', input);
    if (!response.body || !response.headers.get('content-type')?.includes('text/event-stream')) throw new Error('Chat did not return an event stream.');
    return parseEvents(response.body, receive);
  }
  /** Only used in memory for leak detection; never put this in a result. */
  containsToken(text: string): boolean { return Boolean(this.token && text.includes(this.token)); }
}
