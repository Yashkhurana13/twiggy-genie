import { afterEach, describe, expect, it, vi } from 'vitest';
import * as auth from '@/core/auth';
import * as orders from '@/core/orders';
import { AppError } from '@/core/errors';
import { OrderOut } from '@/core/schemas';
import { GET as events } from '@/app/api/orders/[id]/events/route';

describe('order stream without services', () => {
  const profile = { userId: 'stream-user', name: 'Test', diet: 'nonveg' as const, allergens: [], defaultBudget: null, city: 'Bengaluru' as const, lat: 12.97, lng: 77.59, addressText: 'Home' };
  const placed: OrderOut = { id: '550e8400-e29b-41d4-a716-446655440000', status: 'PLACED', items: [], total: 0, address: 'Home', eta_minutes: 20, placed_at: '2026-12-25T00:00:00.000Z', timeline: [{ status: 'PLACED', at: '2026-12-25T00:00:00.000Z' }], can_cancel: true };
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
  function setup() {
    vi.useFakeTimers();
    vi.spyOn(auth, 'authenticate').mockResolvedValue({ profile, kind: 'eval' });
    return vi.spyOn(orders, 'trackOrder');
  }
  async function open(signal?: AbortSignal) {
    return events(new Request(`http://twiggy.test/api/orders/${placed.id}/events`, { signal, headers: { authorization: 'Bearer test' } }), { params: Promise.resolve({ id: placed.id }) });
  }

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
    expect(messages.length).toBeGreaterThan(0);
  });
});

