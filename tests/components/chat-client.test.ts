import { describe, expect, it, vi, afterEach } from 'vitest';
import { cart } from './fixtures';
import { streamTurn, api } from '@/lib/chat-client';

afterEach(() => vi.unstubAllGlobals());
describe('chat transport', () => {
  it('ignores optional AI usage metadata from the server', async () => {
    vi.stubGlobal('fetch', async () => new Response('data: {"type":"mode","mode":"ai","model":"gemini","usage":{"input_tokens":38,"output_tokens":20,"steps":3}}\n\ndata: {"type":"done"}\n\n'));
    const events = [];
    for await (const event of streamTurn({ text: 'food', via: 'typed' })) events.push(event);
    expect(events).toEqual([{ type: 'mode', mode: 'ai', model: 'gemini' }, { type: 'done' }]);
  });
  it('reads checked sentences across SSE and UTF-8 chunk boundaries and sends only the turn', async () => {
    const bytes = new TextEncoder().encode('data: {"type":"text","text":"₹343 dosa"}\r\n\r\ndata: {"type":"done"}\n\n');
    const fetcher = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => new Response(new ReadableStream({ start(c) { for (const byte of bytes) c.enqueue(new Uint8Array([byte])); c.close(); } })));
    vi.stubGlobal('fetch', fetcher);
    const events = [];
    for await (const event of streamTurn({ text: 'dosa', via: 'typed' })) events.push(event);
    expect(events).toEqual([{ type: 'text', text: '₹343 dosa' }, { type: 'done' }]);
    expect(JSON.parse(fetcher.mock.calls[0][1]?.body as string)).toEqual({ text: 'dosa', via: 'typed' });
  });
  it('reports a broken stream rather than silently completing', async () => {
    vi.stubGlobal('fetch', async () => new Response('data: {"type":"text","text":"Wait"}\n\n'));
    await expect(async () => { for await (const event of streamTurn({ text: 'food', via: 'typed' })) void event; }).rejects.toThrow('interrupted');
  });
  it('shows the server next step on an HTTP failure', async () => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ error: { message: 'Session expired.', next_step: 'Sign in again.' } }), { status: 401 }));
    await expect(api('/api/me')).rejects.toThrow('Session expired. Sign in again.');
  });
  it('preserves the server error code for cart replacement decisions', async () => {
    vi.stubGlobal('fetch', async () => Response.json({ error: { code: 'CART_HAS_OTHER_RESTAURANT', message: 'Replace your cart?', next_step: 'Choose whether to replace it.' } }, { status: 409 }));
    await expect(api('/api/cart/items', { method: 'POST', body: '{}' })).rejects.toMatchObject({ status: 409, code: 'CART_HAS_OTHER_RESTAURANT', message: 'Replace your cart? Choose whether to replace it.' });
  });
  it('never uses the mock stream outside development', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const fetcher = vi.fn(async () => new Response('data: {"type":"done"}\n\n'));
    vi.stubGlobal('fetch', fetcher);
    for await (const event of streamTurn({ via: 'typed', text: 'hello' }, { mock: true })) void event;
    expect(fetcher).toHaveBeenCalled();
    vi.unstubAllEnvs();
  });
});

it('rejects malformed server events with a plain recovery message', async () => {
  vi.stubGlobal('fetch', async () => new Response('data: {"type":"preview","preview":{}}\n\n'));
  await expect(async () => { for await (const event of streamTurn({ text: 'dosa', via: 'typed' })) void event; }).rejects.toThrow('unreadable reply');
});

it('does not expose an HTTP status code when a request fails without an error body', async () => {
  vi.stubGlobal('fetch', async () => new Response('down', { status: 503 }));
  await expect(api('/api/me')).rejects.toThrow("Couldn't complete that request. Try again.");
});


it('preserves an opaque bill code from a preview stream', async () => {
  const preview = { type: 'preview', stage: 'first', bill: 'opaque-bill', preview: { ...cart, address: 'MG Road', confirmation_id: 'private', expires_at: '2099-01-01T00:00:00Z', needs_acknowledgement: false, reasons: [] } };
  vi.stubGlobal('fetch', async () => new Response([preview, { type: 'done' }].map(e => `data: ${JSON.stringify(e)}\n\n`).join('')));
  const events = [];
  for await (const event of streamTurn({ text: 'food', via: 'typed' })) events.push(event);
  expect(events[0]).toEqual(preview);
});

it('requires the bill field on a streamed preview', async () => {
  const preview = { type: 'preview', stage: 'first', preview: { ...cart, address: 'MG Road', confirmation_id: 'private', expires_at: '2099-01-01T00:00:00Z', needs_acknowledgement: false, reasons: [] } };
  vi.stubGlobal('fetch', async () => new Response(`data: ${JSON.stringify(preview)}\n\ndata: {"type":"done"}\n\n`));
  await expect(async () => { for await (const event of streamTurn({ text: 'food', via: 'typed' })) void event; }).rejects.toThrow('unreadable reply');
});

it('the development mock renews bill codes and accepts only the displayed bill', async () => {
  vi.stubEnv('NODE_ENV', 'development');
  try {
    const { mockTurn } = await import('@/components/mock-genie');
    const collect = async (input: Parameters<typeof mockTurn>[0]) => {
      const events = [];
      for await (const event of mockTurn(input)) events.push(event);
      return events;
    };
    const first = (await collect({ choose_dish_id: 'fixture-dosa', via: 'typed' })).find(e => e.type === 'preview')!;
    const next = (await collect({ choose_dish_id: 'fixture-idli', via: 'typed' })).find(e => e.type === 'preview')!;
    expect(first.bill).toBeTypeOf('string');
    expect(next.bill).not.toBe(first.bill);
    const stale = await collect({ action: 'confirm', bill: first.bill, via: 'typed' });
    expect(stale.some(e => e.type === 'order')).toBe(false);
    const refreshed = stale.find(e => e.type === 'preview')!;
    expect(refreshed.bill).not.toBe(next.bill);
    const placed = await collect({ text: 'yes', bill: refreshed.bill, via: 'typed' });
    expect(placed.find(e => e.type === 'order')?.order.items[0].dish_id).toBe('fixture-idli');
    expect((await collect({ action: 'confirm', bill: refreshed.bill, via: 'typed' })).some(e => e.type === 'order')).toBe(false);
    const another = (await collect({ choose_dish_id: 'fixture-dosa', via: 'typed' })).find(e => e.type === 'preview')!;
    const placedAgain = await collect({ action: 'confirm', bill: another.bill, via: 'typed' });
    expect(placedAgain.find(e => e.type === 'order')?.order.id).not.toBe(placed.find(e => e.type === 'order')?.order.id);
    const amended = (await collect({ choose_dish_id: 'fixture-dosa', via: 'typed' })).find(e => e.type === 'preview')!;
    await collect({ text: 'show other options', bill: amended.bill, via: 'typed' });
    expect((await collect({ action: 'confirm', bill: amended.bill, via: 'typed' })).some(e => e.type === 'order')).toBe(false);

  } finally { vi.unstubAllEnvs(); }
});
