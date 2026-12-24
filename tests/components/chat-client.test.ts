import { describe, expect, it, vi, afterEach } from 'vitest';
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
