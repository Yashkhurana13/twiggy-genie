import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import * as auth from '@/core/auth';
import * as orders from '@/core/orders';
import { AppError } from '@/core/errors';
import { MenuOut, SearchOut } from '@/core/catalogue';
import { CartOut, OrderOut, PreviewOut } from '@/core/schemas';
import { GET as events } from '@/app/api/orders/[id]/events/route';
import { contractApp } from '../helpers/app';
import { api, evalToken, mcpClient, tool } from '../helpers/contract';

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

describe('REST over HTTP', () => {
  let url: string;
  beforeAll(async () => { url = (await contractApp()).url; });

  it('shares catalogue, cart, preview and order shapes and state with MCP', async () => {
    const token = await evalToken(url);
    const client = await mcpClient(url, token);
    try {
      const response = await api(url, token, '/api/restaurants?max_price=500&min_spice=0&include_closed=false&exclude_allergens=peanut&limit=8');
      expect(response.status).toBe(200);
      const search = SearchOut.parse(await response.json());
      expect(search.restaurants.length).toBeGreaterThan(0);
      const entry = search.restaurants[0];
      const menu = MenuOut.parse(await (await api(url, token, `/api/restaurants/${entry.restaurant.id}/menu`)).json());
      expect(menu.restaurant.id).toBe(entry.restaurant.id);
      const dish = entry.dishes[0];
      const added = await api(url, token, '/api/cart/items', 'POST', { dish_id: dish.id, diet: 'nonveg', exclude_allergens: ['peanut'], max_total: 1000 });
      expect(added.status).toBe(200);
      const cart = CartOut.parse(await added.json());
      expect(cart.items[0].dish.id).toBe(dish.id);
      expect(await tool(client, 'view_cart', {}, CartOut)).toEqual(cart);
      const updated = CartOut.parse(await (await api(url, token, `/api/cart/items/${dish.id}`, 'PATCH', { quantity: 2 })).json());
      expect(updated.total).toBe(dish.price * 2);
      expect(CartOut.parse(await (await api(url, token, '/api/cart')).json())).toEqual(updated);
      const preview = PreviewOut.parse(await (await api(url, token, '/api/orders/preview', 'POST', {})).json());
      const placed = await api(url, token, '/api/orders', 'POST', { confirmation_id: preview.confirmation_id });
      expect(placed.status).toBe(201);
      const order = OrderOut.parse(await placed.json());
      expect(OrderOut.parse(await (await api(url, token, `/api/orders/${order.id}`)).json()).id).toBe(order.id);
      const history = await (await api(url, token, '/api/orders')).json();
      expect(history).toHaveLength(1);
      expect(OrderOut.parse(history[0]).id).toBe(order.id);
      expect(OrderOut.parse(await (await api(url, token, `/api/orders/${order.id}/cancel`, 'POST')).json()).status).toBe('CANCELLED');
      const stream = await api(url, token, `/api/orders/${order.id}/events`);
      expect(await stream.text()).toContain('"status":"CANCELLED"');
      await api(url, token, '/api/cart/items', 'POST', { dish_id: dish.id });
      const cleared = await api(url, token, '/api/cart', 'DELETE');
      expect(cleared.status).toBe(200);
      expect(CartOut.parse(await (await api(url, token, '/api/cart')).json()).items).toEqual([]);
    } finally { await client.close(); }
  });

  it('rejects forged fields, invalid query encodings and malformed JSON', async () => {
    const token = await evalToken(url);
    for (const path of ['/api/restaurants?user_id=other', '/api/restaurants?max_price=abc', '/api/restaurants?max_price=', '/api/restaurants?max_price=1&max_price=2', '/api/restaurants?veg_only=maybe']) {
      const response = await api(url, token, path);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: { code: 'INVALID_INPUT' } });
    }
    for (const [path, method, body] of [
      ['/api/cart/items', 'POST', { dish_id: 'D0001', user_id: 'other' }],
      ['/api/cart/items/D0001', 'PATCH', { quantity: 1, dish_id: 'D0002' }],
      ['/api/orders/preview', 'POST', { address: 'forged' }],
      ['/api/orders', 'POST', { confirmation_id: 'forged', total: 1 }],
      ['/api/cart', 'DELETE', { user_id: 'other' }],
      ['/api/orders/not-an-id/cancel', 'POST', { address: 'forged' }],
    ] as const) {
      const response = await api(url, token, path, method, body);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: { code: 'INVALID_INPUT' } });
    }
    const malformed = await fetch(new URL('/api/cart/items', url), { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: '{' });
    expect(malformed.status).toBe(400);
  });

  it('enforces authentication, cookie Origin checks and order isolation without adding CORS to REST', async () => {
    for (const path of ['/api/restaurants', '/api/cart', '/api/orders', '/api/orders/missing/events']) {
      const response = await fetch(new URL(path, url));
      expect(response.status).toBe(401);
      expect(response.headers.get('access-control-allow-origin')).toBeNull();
    }
    const token = await evalToken(url);
    const response = await fetch(new URL('/api/cart', url), { method: 'DELETE', headers: { cookie: `twg_session=${token}`, origin: 'https://elsewhere.test' } });
    expect(response.status).toBe(403);
    for (const path of ['/api/orders/not-an-id', '/api/orders/not-an-id/events']) {
      expect((await api(url, token, path)).status).toBe(404);
    }
  });
});
