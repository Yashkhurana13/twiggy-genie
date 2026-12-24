import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import * as catalogue from '@/core/catalogue';
import { CartOut, OrderOut, PreviewOut } from '@/core/schemas';
import { contractApp } from '../helpers/app';
import { api, evalToken, mcpClient, tool, toolError } from '../helpers/contract';

const names = ['search_restaurants', 'get_menu', 'add_to_cart', 'update_cart_item', 'view_cart', 'preview_order', 'place_order', 'track_order', 'cancel_order'];

describe('MCP over HTTP', () => {
  let url: string;
  const clients: Client[] = [];
  beforeAll(async () => { url = (await contractApp()).url; });
  afterAll(async () => { await Promise.all(clients.map((client) => client.close())); });

  it('serves initialize, list and calls as stateless JSON and completes the ordering journey', async () => {
    const token = await evalToken(url);
    const exchanges: { method: string; status: number; type: string | null; session: string | null }[] = [];
    const client = new Client({ name: 'http-contract', version: '1' });
    clients.push(client);
    await client.connect(new StreamableHTTPClientTransport(new URL('/mcp', url), {
      requestInit: { headers: { authorization: `Bearer ${token}` } },
      fetch: async (input, init) => {
        const response = await fetch(input, init);
        exchanges.push({ method: typeof init?.body === 'string' ? JSON.parse(init.body).method : '', status: response.status, type: response.headers.get('content-type'), session: response.headers.get('mcp-session-id') });
        return response;
      },
    }));
    expect((await client.listTools()).tools.map((entry) => entry.name).sort()).toEqual([...names].sort());
    const search = await tool(client, 'search_restaurants', { max_price: 500 }, catalogue.SearchOut);
    expect(search.restaurants.length).toBeGreaterThan(0);
    const entry = search.restaurants[0];
    const menu = await tool(client, 'get_menu', { restaurant_id: entry.restaurant.id }, catalogue.MenuOut);
    expect(menu.restaurant.id).toBe(entry.restaurant.id);
    const dish = entry.dishes[0];
    const cart = await tool(client, 'add_to_cart', { dish_id: dish.id, quantity: 1 }, CartOut);
    expect(cart.items[0].dish.id).toBe(dish.id);
    const updated = await tool(client, 'update_cart_item', { dish_id: dish.id, quantity: 2 }, CartOut);
    expect(updated.total).toBe(dish.price * 2);
    expect((await tool(client, 'view_cart', {}, CartOut)).total).toBe(updated.total);
    const preview = await tool(client, 'preview_order', {}, PreviewOut);
    const order = await tool(client, 'place_order', { confirmation_id: preview.confirmation_id }, OrderOut);
    expect(order.total).toBe(updated.total);
    expect((await tool(client, 'track_order', { order_id: order.id }, OrderOut)).id).toBe(order.id);
    expect((await tool(client, 'cancel_order', { order_id: order.id }, OrderOut)).status).toBe('CANCELLED');
    expect((await tool(client, 'view_cart', {}, CartOut)).items).toEqual([]);
    for (const method of ['initialize', 'tools/list', 'tools/call']) {
      expect(exchanges.find((exchange) => exchange.method === method)).toMatchObject({ status: 200, type: expect.stringContaining('application/json'), session: null });
    }
    const second = await mcpClient(url, token);
    clients.push(second);
    expect((await second.listTools()).tools).toHaveLength(9);
    await toolError(second, 'preview_order', {}, 'CART_EMPTY');
  });

  it('rejects missing, malformed, cookie-only, revoked and session credentials with a bearer challenge', async () => {
    const token = await evalToken(url);
    const created = await api(url, token, '/api/tokens', 'POST', { label: 'revoked contract' });
    const { token: revoked } = await created.json();
    const tokens = await (await api(url, token, '/api/tokens')).json();
    expect((await api(url, token, `/api/tokens/${tokens[0].id}`, 'DELETE')).status).toBe(200);
    const demo = await fetch(new URL('/api/demo', url), { method: 'POST', headers: { origin: new URL(url).origin, 'content-type': 'application/json' }, body: JSON.stringify({ profile: 'jain' }) });
    const session = demo.headers.get('set-cookie')!.split(';')[0].split('=')[1];
    const invalidHeaders: Record<string, string>[] = [{}, { authorization: 'Basic wrong' }, { authorization: 'Bearer wrong' }, { cookie: `twg_session=${token}` }, { authorization: `Bearer ${revoked}` }, { authorization: `Bearer ${session}` }];
    for (const headers of invalidHeaders) {
      const response = await fetch(new URL('/mcp', url), { method: 'POST', headers, body: 'not-json' });
      expect(response.status).toBe(401);
      expect(response.headers.get('www-authenticate')).toBe('Bearer');
    }
  });
});
