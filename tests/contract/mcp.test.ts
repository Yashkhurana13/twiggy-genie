import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import * as auth from '@/core/auth';
import * as catalogue from '@/core/catalogue';
import * as carts from '@/core/cart';
import * as checkout from '@/core/checkout';
import * as limits from '@/core/rate-limit';
import * as orders from '@/core/orders';
import { AppError } from '@/core/errors';
import { CartOut, OrderOut, PreviewOut } from '@/core/schemas';
import type { Profile } from '@/core/types';
import { DELETE, GET, OPTIONS, POST } from '@/app/mcp/route';
import { contractApp } from '../helpers/app';
import { api, evalToken, mcpClient, tool, toolError } from '../helpers/contract';

const names = ['search_restaurants', 'get_menu', 'add_to_cart', 'update_cart_item', 'view_cart', 'preview_order', 'place_order', 'track_order', 'cancel_order'];
const profile: Profile = { userId: 'test-user', name: 'Test', diet: 'nonveg', allergens: [], defaultBudget: null, city: 'Bengaluru', lat: 12.97, lng: 77.59, addressText: 'Home' };
const emptyCart = { restaurant: null, items: [], total: 0, eta_minutes: 0, rules: { diets: [], allergens: [], max_total: null }, warnings: [] };

describe('MCP boundaries without services', () => {
  const clients: Client[] = [];
  afterEach(async () => { await Promise.all(clients.splice(0).map((client) => client.close())); vi.restoreAllMocks(); });

  async function client() {
    vi.spyOn(auth, 'authenticate').mockResolvedValue({ profile, kind: 'eval' });
    vi.spyOn(limits, 'hitLimit').mockResolvedValue(false);
    const connected = new Client({ name: 'in-process-client', version: '1.0.0' });
    clients.push(connected);
    await connected.connect(new StreamableHTTPClientTransport(new URL('http://twiggy.test/mcp'), {
      requestInit: { headers: { authorization: 'Bearer test-token' } },
      fetch: async (input, init) => {
        const request = new Request(input, init);
        return request.method === 'POST' ? POST(request) : GET();
      },
    }));
    await connected.listTools();
    return connected;
  }

  it('advertises nine strict, described tools with core output schemas', async () => {
    const connected = await client();
    const { tools } = await connected.listTools();
    expect(tools.map((entry) => entry.name).sort()).toEqual([...names].sort());
    for (const entry of tools) {
      expect(entry.inputSchema).toMatchObject({ type: 'object', additionalProperties: false });
      expect(entry.outputSchema).toMatchObject({ type: 'object' });
      expect(entry.description).toMatch(/user/i);
      for (const property of Object.values(entry.inputSchema.properties ?? {})) {
        expect(property).toMatchObject({ description: expect.stringMatching(/example:/i) });
      }
    }
    expect(tools.find((entry) => entry.name === 'preview_order')?.description).toMatch(/show.*items.*total.*clear yes/i);
    expect(tools.find((entry) => entry.name === 'place_order')?.description).toMatch(/never.*clear yes/i);
    expect(tools.find((entry) => entry.name === 'place_order')?.description).toMatch(/acknowledge_total.*exact total/i);
  });

  it('accepts null optional arguments, preserves strictness and strips extra core fields', async () => {
    const connected = await client();
    vi.spyOn(catalogue, 'searchRestaurants').mockImplementation(async (_p, args) => {
      expect(Object.values(args).every((value) => value !== null)).toBe(true);
      return { restaurants: [], profile_rules: { diet: 'nonveg', allergens: [] }, rules: emptyCart.rules, reason: 'No matches.', relax_filter: 'query', raw_description: 'private' };
    });
    vi.spyOn(carts, 'viewCart').mockResolvedValue({ ...emptyCart, raw_description: 'private' } as CartOut);
    const search = await tool(connected, 'search_restaurants', { query: null, cuisine: null, veg_only: null, max_price: null, min_spice: null, max_spice: null, min_rating: null, max_eta_minutes: null, include_closed: null, limit: null, diet: null, exclude_allergens: null, max_total: null }, catalogue.SearchOut);
    expect(search.reason).toBe('No matches.');
    const cart = await connected.callTool({ name: 'view_cart', arguments: {} });
    expect(cart.structuredContent).toEqual(emptyCart);
    expect(JSON.stringify(cart)).not.toContain('private');
    for (const name of names) {
      const invalid = await connected.callTool({ name, arguments: { user_id: 'forged', address: 'elsewhere', price: 1 } });
      expect(invalid.isError).toBe(true);
    }
  });

  it('returns AppError as JSON text accepted by a schema-validating real client', async () => {
    const connected = await client();
    vi.spyOn(checkout, 'previewOrder').mockRejectedValue(new AppError('CART_EMPTY', 'Your cart is empty.', 'Add a dish first.', { private: 'hidden' }));
    expect(await toolError(connected, 'preview_order', {}, 'CART_EMPTY')).toEqual({ code: 'CART_EMPTY', message: 'Your cart is empty.', next_step: 'Add a dish first.' });
  });

  it('treats null optional fields as missing on add, update, preview, place and track', async () => {
    const connected = await client();
    const noNulls = (args: object) => { expect(Object.values(args)).not.toContain(null); };
    vi.spyOn(carts, 'addToCart').mockImplementation(async (_profile, args) => { noNulls(args); return emptyCart; });
    vi.spyOn(carts, 'updateCartItem').mockImplementation(async (_profile, args) => { noNulls(args); return emptyCart; });
    vi.spyOn(checkout, 'previewOrder').mockImplementation(async (_profile, args) => { noNulls(args); throw new AppError('CART_EMPTY'); });
    vi.spyOn(checkout, 'placeOrder').mockImplementation(async (_profile, args) => { noNulls(args); throw new AppError('CONFIRMATION_INVALID'); });
    vi.spyOn(orders, 'trackOrder').mockImplementation(async (_profile, id) => { expect(id).toBeUndefined(); throw new AppError('NOT_FOUND'); });
    const rules = { diet: null, exclude_allergens: null, max_total: null };
    await tool(connected, 'add_to_cart', { dish_id: 'D0001', quantity: null, replace_cart: null, ...rules }, CartOut);
    await tool(connected, 'update_cart_item', { dish_id: 'D0001', quantity: 1, ...rules }, CartOut);
    await toolError(connected, 'preview_order', rules, 'CART_EMPTY');
    await toolError(connected, 'place_order', { confirmation_id: 'made-up', acknowledge_total: null }, 'CONFIRMATION_INVALID');
    await toolError(connected, 'track_order', { order_id: null }, 'NOT_FOUND');
    for (const [name, args] of [['get_menu', { restaurant_id: null }], ['update_cart_item', { dish_id: 'D0001', quantity: null }], ['place_order', { confirmation_id: null }], ['cancel_order', { order_id: null }]] as const) {
      expect((await connected.callTool({ name, arguments: args })).isError).toBe(true);
    }
  });

  it.each(['expired', 'revoked'])('challenges %s credentials rejected by the authenticator', async () => {
    vi.spyOn(auth, 'authenticate').mockResolvedValue(null);
    const response = await POST(new Request('http://twiggy.test/mcp', { method: 'POST', headers: { authorization: `Bearer twg_${'a'.repeat(64)}` }, body: 'not-json' }));
    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toBe('Bearer');
  });

  it('returns generic unexpected errors and logs no personal data', async () => {
    const connected = await client();
    const messages: unknown[][] = [];
    vi.spyOn(console, 'error').mockImplementation((...args) => { messages.push(args); });
    vi.spyOn(carts, 'viewCart').mockRejectedValue(new Error('private-user-token-address'));
    const error = await toolError(connected, 'view_cart', {}, 'INTERNAL_ERROR');
    expect(JSON.stringify([error, messages])).not.toContain('private-user-token-address');
    expect(messages.length).toBeGreaterThan(0);
  });

  it('requires bearer credentials before parsing, refuses session tokens and ignores cookies', async () => {
    const authenticate = vi.spyOn(auth, 'authenticate').mockResolvedValue(null);
    for (const authorization of [undefined, '', 'Basic bad', 'Bearer', 'Bearer a b', 'Bearer bad']) {
      const response = await POST(new Request('http://twiggy.test/mcp', { method: 'POST', body: 'not-json', headers: { cookie: 'twg_session=valid-cookie', ...(authorization === undefined ? {} : { authorization }) } }));
      expect(response.status).toBe(401);
      expect(response.headers.get('www-authenticate')).toBe('Bearer');
      expect(response.headers.get('access-control-allow-origin')).toBe('*');
    }
    authenticate.mockResolvedValue({ profile, kind: 'session' });
    expect((await POST(new Request('http://twiggy.test/mcp', { method: 'POST', headers: { authorization: 'Bearer session' } }))).status).toBe(401);
  });

  it.each(['mcp', 'eval', 'internal'])('accepts %s credentials', async (kind) => {
    vi.spyOn(auth, 'authenticate').mockResolvedValue({ profile, kind });
    vi.spyOn(limits, 'hitLimit').mockResolvedValue(false);
    const response = await POST(new Request('http://twiggy.test/mcp', {
      method: 'POST', headers: { authorization: 'Bearer accepted', 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } }),
    }));
    expect(response.status).toBe(200);
    expect(response.headers.get('mcp-session-id')).toBeNull();
  });

  it('limits each authenticated user to 600 requests per ten minutes', async () => {
    vi.spyOn(auth, 'authenticate').mockResolvedValue({ profile, kind: 'eval' });
    vi.spyOn(limits, 'hitLimit').mockImplementation(async (key, max, window) => {
      if (key !== `mcp:user:${profile.userId}` || max !== 600 || window !== 600_000) throw new Error('Wrong rate limit.');
      return true;
    });
    const response = await POST(new Request('http://twiggy.test/mcp', { method: 'POST', headers: { authorization: 'Bearer accepted' } }));
    expect(response.status).toBe(429);
    expect(response.headers.get('retry-after')).toBeTruthy();
  });

  it('allows Inspector preflights and refuses GET and DELETE with CORS', () => {
    const response = OPTIONS();
    expect(response.status).toBe(204);
    expect(response.headers.get('access-control-allow-origin')).toBe('*');
    expect(response.headers.get('access-control-allow-headers')?.toLowerCase()).toContain('authorization');
    expect(response.headers.get('access-control-allow-headers')?.toLowerCase()).toContain('mcp-protocol-version');
    expect(response.headers.get('access-control-allow-methods')).toContain('POST');
    for (const result of [GET(), DELETE()]) {
      expect(result.status).toBe(405);
      expect(result.headers.get('allow')).toContain('POST');
      expect(result.headers.get('access-control-allow-origin')).toBe('*');
    }
  });
});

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
