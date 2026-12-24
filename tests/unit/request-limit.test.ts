import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as auth from '@/core/auth';
import * as carts from '@/core/cart';
import * as limits from '@/core/rate-limit';
import { GET as me } from '@/app/api/me/route';
import { GET as cart } from '@/app/api/cart/route';
import { POST as add } from '@/app/api/cart/items/route';
import { POST as mcp } from '@/app/mcp/route';

const profile = { userId: 'test-user', name: 'Test', diet: 'nonveg' as const, allergens: [], defaultBudget: null, city: 'Bengaluru' as const, lat: 12.97, lng: 77.59, addressText: 'Home' };
const context = { params: Promise.resolve({}) };
const empty = { restaurant: null, items: [], total: 0, eta_minutes: 0, rules: { diets: [], allergens: [], max_total: null }, warnings: [] };
function request(path: string, method = 'GET', body?: string) {
  return new Request(`http://twiggy.test${path}`, { method, headers: { authorization: 'Bearer test', 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body });
}
const initialize = () => request('/mcp', 'POST', JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } }));
beforeEach(() => {
  vi.spyOn(auth, 'authenticate').mockResolvedValue({ profile, kind: 'eval' });
  vi.spyOn(carts, 'viewCart').mockResolvedValue(empty);
});
afterEach(() => { vi.restoreAllMocks(); });

it('shares the last two requests between REST and MCP, then refuses REST before core work', async () => {
  const counts = new Map([['requests:user:test-user', 598]]);
  vi.spyOn(limits, 'hitLimit').mockImplementation(async (key, max, window) => {
    expect(max).toBe(600); expect(window).toBe(600_000);
    const count = (counts.get(key) ?? 0) + 1;
    counts.set(key, count);
    return count > max;
  });
  expect((await me(request('/api/me'), context)).status).toBe(200);
  expect((await mcp(initialize())).status).toBe(200);
  vi.mocked(carts.viewCart).mockImplementation(async () => { throw new Error('Core work must not run after the limit.'); });
  const response = await cart(request('/api/cart'), context);
  expect(response.status).toBe(429);
  expect(response.headers.get('retry-after')).toBe('600');
  expect(await response.json()).toMatchObject({ error: { code: 'RATE_LIMITED' } });
  expect(counts.get('requests:user:test-user')).toBe(601);
});

it('counts one authenticated MCP POST exactly once', async () => {
  let calls = 0;
  vi.spyOn(limits, 'hitLimit').mockImplementation(async () => { calls++; return false; });
  expect((await mcp(initialize())).status).toBe(200);
  expect(calls).toBe(1);
});

it('returns 429 before reading or validating a signed-in REST body', async () => {
  vi.spyOn(limits, 'hitLimit').mockResolvedValue(true);
  const response = await add(request('/api/cart/items', 'POST', 'not-json'), context);
  expect(response.status).toBe(429);
  expect(response.headers.get('retry-after')).toBe('600');
});

it('does not charge an unauthenticated request to a user', async () => {
  vi.mocked(auth.authenticate).mockResolvedValue(null);
  let calls = 0;
  vi.spyOn(limits, 'hitLimit').mockImplementation(async () => { calls++; return false; });
  expect((await me(request('/api/me'), context)).status).toBe(401);
  expect(calls).toBe(0);
});
