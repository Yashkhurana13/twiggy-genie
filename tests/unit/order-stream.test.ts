import { afterEach, describe, expect, it, vi } from 'vitest';
import * as auth from '@/core/auth';
import * as orders from '@/core/orders';
import { AppError } from '@/core/errors';
import { OrderOut } from '@/core/schemas';
import { GET as events } from '@/app/api/orders/[id]/events/route';
import { after } from 'next/server';

const { acquire, release } = vi.hoisted(() => ({ acquire: vi.fn(), release: vi.fn() }));
vi.mock('next/server', () => ({ after: vi.fn() }));
vi.mock('@/core/rate-limit', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/core/rate-limit')>(),
  hitLimit: vi.fn(async () => false),
  acquireOrderStream: acquire,
}));

describe('order stream without services', () => {
  const profile = { userId: 'stream-user', name: 'Test', diet: 'nonveg' as const, allergens: [], defaultBudget: null, city: 'Bengaluru' as const, lat: 12.97, lng: 77.59, addressText: 'Home' };
  const placed: OrderOut = { restaurant: { id: 'R001', name: 'Chaat Hub 1' }, id: '550e8400-e29b-41d4-a716-446655440000', status: 'PLACED', items: [], total: 0, address: 'Home', eta_minutes: 20, placed_at: '2026-12-25T00:00:00.000Z', timeline: [{ status: 'PLACED', at: '2026-12-25T00:00:00.000Z' }], can_cancel: true };
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
  function setup() {
    vi.useFakeTimers();
    vi.mocked(after).mockReset();
    release.mockReset().mockResolvedValue(undefined);
    acquire.mockReset().mockResolvedValue(release);
    vi.spyOn(auth, 'authenticate').mockResolvedValue({ profile, kind: 'eval' });
    return vi.spyOn(orders, 'trackOrder');
  }
  async function open(signal?: AbortSignal) {
    return events(new Request(`http://twiggy.test/api/orders/${placed.id}/events`, { signal, headers: { authorization: 'Bearer test' } }), { params: Promise.resolve({ id: placed.id }) });
  }

  it.each(['disconnect', 'reader cancel', 'DELIVERED', 'CANCELLED', 'initial DELIVERED', 'initial CANCELLED', 'error', 'lifetime', 'already aborted'] as const)(
    'keeps cleanup alive with after until release finishes on %s', async (ending) => {
      const track = setup().mockResolvedValue(placed);
      const controller = new AbortController();
      let releaseLease!: () => void;
      release.mockReturnValue(new Promise<void>((resolve) => { releaseLease = resolve; }));
      const status = ending.includes('DELIVERED') ? 'DELIVERED' : 'CANCELLED';
      const final: OrderOut = { ...placed, status, can_cancel: false, timeline: [...placed.timeline, { status, at: '2026-12-25T00:04:00.000Z' }] };
      if (ending.startsWith('initial')) track.mockResolvedValue(final);
      else if (ending === 'DELIVERED' || ending === 'CANCELLED') track.mockResolvedValueOnce(placed).mockResolvedValue(final);
      else if (ending === 'error') {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        track.mockResolvedValueOnce(placed).mockRejectedValue(new Error('poll failed'));
      } else if (ending === 'already aborted') controller.abort();

      // The handler returns while the lease release is still pending.
      const response = await open(controller.signal);
      expect(response.status).toBe(200);
      expect(after).toHaveBeenCalledTimes(1);
      const completion = vi.mocked(after).mock.calls[0][0];
      expect(completion).toBeInstanceOf(Promise);
      if (!(completion instanceof Promise)) throw new Error('Expected a completion promise');
      let finished = false;
      void completion.then(() => { finished = true; });
      let cancellation: Promise<void> | undefined;
      if (ending === 'disconnect') controller.abort();
      else if (ending === 'reader cancel') cancellation = response.body!.cancel();
      else if (ending === 'lifetime') await vi.advanceTimersByTimeAsync(300_000);
      else if (!ending.startsWith('initial') && ending !== 'already aborted') await vi.advanceTimersByTimeAsync(1000);
      await Promise.resolve();
      expect(release).toHaveBeenCalledTimes(1);
      expect(finished).toBe(false);

      releaseLease();
      await completion;
      await cancellation;
      if (ending !== 'reader cancel') await response.text();
      expect(finished).toBe(true);
      // A second ending must not release the same lease again.
      controller.abort();
      await vi.advanceTimersByTimeAsync(300_000);
      expect(release).toHaveBeenCalledTimes(1);
    },
  );

  it('settles the registered cleanup promise even if releasing the lease fails', async () => {
    setup().mockResolvedValue(placed);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    let failRelease!: (error: Error) => void;
    release.mockReturnValue(new Promise<void>((_, reject) => { failRelease = reject; }));
    const response = await open();
    expect(after).toHaveBeenCalledTimes(1);
    const completion = vi.mocked(after).mock.calls[0][0];
    expect(completion).toBeInstanceOf(Promise);
    const cancellation = response.body!.cancel();
    failRelease(new Error('release failed'));
    await expect(completion).resolves.toBeUndefined();
    await cancellation;
    expect(release).toHaveBeenCalledTimes(1);
  });

  it.each(['DELIVERED', 'CANCELLED'] as const)('sends heartbeats and status changes, then closes at %s', async (status) => {
    const track = setup();
    const final: OrderOut = { ...placed, status, can_cancel: false, timeline: [...placed.timeline, { status, at: '2026-12-25T00:04:00.000Z' }] };
    track.mockResolvedValueOnce(placed).mockResolvedValue(final);
    const response = await open();
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    const body = response.text();
    await vi.advanceTimersByTimeAsync(1000);
    const text = await body;
    expect(text).toContain(': heartbeat');
    expect(text).toContain('event: status');
    expect(text).toContain('"status":"PLACED"');
    expect(text).toContain(`"status":"${status}"`);
    const updates = text.split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)));
    expect(updates.map(update => OrderOut.parse(update.order).restaurant)).toEqual([placed.restaurant, final.restaurant]);
    expect(acquire).toHaveBeenCalledWith(profile.userId);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('stops polling on request abort and reader cancellation', async () => {
    let reads = 0;
    setup().mockImplementation(async () => { reads++; return placed; });
    const controller = new AbortController();
    const response = await open(controller.signal);
    const reader = response.body!.getReader();
    await reader.read();
    controller.abort();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(reads).toBe(1);
    await reader.cancel();
    const another = await open();
    await another.body!.cancel();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(reads).toBe(2);
    expect(release).toHaveBeenCalledTimes(2);
  });

  it('sends heartbeat comments during quiet periods without repeating a status', async () => {
    setup().mockResolvedValue(placed);
    const controller = new AbortController();
    const response = await open(controller.signal);
    const body = response.text();
    await vi.advanceTimersByTimeAsync(16_000);
    controller.abort();
    const text = await body;
    expect(text.match(/: heartbeat/g)!.length).toBeGreaterThanOrEqual(2);
    expect(text.match(/event: status/g)).toHaveLength(1);
  });

  it('emits every transition from the core timeline if a slow read skips ahead', async () => {
    const final: OrderOut = {
      ...placed, status: 'DELIVERED', can_cancel: false,
      timeline: [
        ...placed.timeline,
        { status: 'ACCEPTED', at: '2026-12-25T00:00:20.000Z' },
        { status: 'PREPARING', at: '2026-12-25T00:01:00.000Z' },
        { status: 'OUT_FOR_DELIVERY', at: '2026-12-25T00:02:00.000Z' },
        { status: 'DELIVERED', at: '2026-12-25T00:04:00.000Z' },
      ],
    };
    setup().mockResolvedValueOnce(placed).mockResolvedValue(final);
    const response = await open();
    const body = response.text();
    await vi.advanceTimersByTimeAsync(1000);
    const text = await body;
    const statuses = text.split('\n').filter((line) => line.startsWith('data: ')).map((line) => JSON.parse(line.slice(6)).status);
    expect(statuses).toEqual(['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED']);
  });

  it('returns not found before opening an SSE connection', async () => {
    setup().mockRejectedValue(new AppError('NOT_FOUND', 'Order not found.', 'Choose your order.'));
    const response = await open();
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ error: { code: 'NOT_FOUND' } });
    expect(acquire).not.toHaveBeenCalled();
  });

  it('hides and logs no personal data if polling fails after the stream opens', async () => {
    const messages: unknown[][] = [];
    vi.spyOn(console, 'error').mockImplementation((...args) => { messages.push(args); });
    setup().mockResolvedValueOnce(placed).mockRejectedValue(new Error('secret-order-address'));
    const response = await open();
    const body = response.text();
    await vi.advanceTimersByTimeAsync(1000);
    const text = await body;
    expect(text).toContain('event: error');
    expect(JSON.stringify([text, messages])).not.toContain('secret-order-address');
    expect(messages).toHaveLength(1);
    expect(JSON.parse(messages[0][0] as string)).toMatchObject({ level: 'error', event: 'order_stream.error', status: 'Error', route: '/api/orders/[id]/events', request_id: expect.stringMatching(/^[a-f0-9-]{36}$/) });
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('refuses a sixth stream with Retry-After before returning SSE', async () => {
    setup().mockResolvedValue(placed);
    acquire.mockRejectedValue(new AppError('RATE_LIMITED', 'Too many streams.', 'Close an order stream and retry.'));
    const response = await open();
    expect(response.status).toBe(429);
    expect(Number(response.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(await response.json()).toMatchObject({ error: { code: 'RATE_LIMITED' } });
    expect(release).not.toHaveBeenCalled();
  });

  it.each(['DELIVERED', 'CANCELLED'] as const)('releases an already %s order immediately', async (status) => {
    setup().mockResolvedValue({ ...placed, status, timeline: [...placed.timeline, { status, at: '2026-12-25T00:04:00.000Z' }] });
    const response = await open();
    expect(await response.text()).toContain(`"status":"${status}"`);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('releases the lease if the request was aborted while opening', async () => {
    setup().mockResolvedValue(placed);
    const controller = new AbortController();
    acquire.mockImplementation(async () => { controller.abort(); return release; });
    const response = await open(controller.signal);
    expect(await response.text()).toBe('');
    expect(release).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(orders.trackOrder).toHaveBeenCalledTimes(1);
  });

  it('ends after five minutes and releases its lease even without a disconnect', async () => {
    setup().mockResolvedValue(placed);
    const response = await open();
    const body = response.text();
    await vi.advanceTimersByTimeAsync(300_000);
    expect(release).toHaveBeenCalledTimes(1);
    expect(await body).toContain(': heartbeat');
    const reads = vi.mocked(orders.trackOrder).mock.calls.length;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(orders.trackOrder).toHaveBeenCalledTimes(reads);
  });
});
