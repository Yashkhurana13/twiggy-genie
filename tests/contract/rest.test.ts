import { beforeAll, describe, expect, it } from 'vitest';
import { MenuOut, SearchOut } from '@/core/catalogue';
import { CartOut, OrderOut, PreviewOut } from '@/core/schemas';
import { contractApp } from '../helpers/app';
import { api, evalToken, mcpClient, tool } from '../helpers/contract';

describe('REST over HTTP', () => {
  let url: string;
  beforeAll(async () => { url = (await contractApp()).url; });

  it('returns 404 for the retired session endpoint', async () => {
    const response = await fetch(new URL('/api/demo', url), {
      method: 'POST', headers: { origin: new URL(url).origin, 'content-type': 'application/json' }, body: JSON.stringify({ profile: 'jain' }),
    });
    expect(response.status).toBe(404);
    expect(response.headers.get('content-type')).toContain('application/json');
    expect(await response.json()).toEqual({ error: {
      code: 'NOT_FOUND', message: expect.any(String), next_step: expect.any(String),
    } });
    expect(response.headers.get('set-cookie')).toBeNull();
  });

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
      const expectedRestaurant = { id: entry.restaurant.id, name: entry.restaurant.name };
      expect(order.restaurant).toEqual(expectedRestaurant);
      expect(OrderOut.parse(await (await api(url, token, `/api/orders/${order.id}`)).json())).toMatchObject({ id: order.id, restaurant: expectedRestaurant });
      const history = await (await api(url, token, '/api/orders')).json();
      expect(history).toHaveLength(1);
      expect(OrderOut.parse(history[0])).toMatchObject({ id: order.id, restaurant: expectedRestaurant });
      expect(OrderOut.parse(await (await api(url, token, `/api/orders/${order.id}/cancel`, 'POST')).json())).toMatchObject({ status: 'CANCELLED', restaurant: expectedRestaurant });
      const stream = await api(url, token, `/api/orders/${order.id}/events`);
      const streamed = await stream.text();
      expect(streamed).toContain('"status":"CANCELLED"');
      const update = JSON.parse(streamed.split('\n').find(line => line.startsWith('data: '))!.slice(6));
      expect(OrderOut.parse(update.order).restaurant).toEqual(expectedRestaurant);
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
