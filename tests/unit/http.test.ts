import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import * as auth from '@/core/auth';
import * as cart from '@/core/cart';
import * as checkout from '@/core/checkout';
import * as orders from '@/core/orders';
import * as limits from '@/core/rate-limit';
import { AppError } from '@/core/errors';
import { OrderOut } from '@/core/schemas';
import { route, type RouteHandler } from '@/lib/http';
import { POST as cancel } from '@/app/api/orders/[id]/cancel/route';
import { POST as preview } from '@/app/api/orders/preview/route';
import { DELETE as clear } from '@/app/api/cart/route';

const context = { params: Promise.resolve({ id: '550e8400-e29b-41d4-a716-446655440000' }) };
const profile = { userId: 'test-user', name: 'Test', diet: 'nonveg' as const, allergens: [], defaultBudget: null, city: 'Bengaluru' as const, lat: 12.97, lng: 77.59, addressText: 'Home' };
const cancelled: OrderOut = { id: '550e8400-e29b-41d4-a716-446655440000', status: 'CANCELLED', items: [], total: 0, address: 'Home', eta_minutes: 20, placed_at: '2026-12-25T00:00:00.000Z', timeline: [{ status: 'CANCELLED', at: '2026-12-25T00:00:01.000Z' }], can_cancel: false };

afterEach(() => { vi.restoreAllMocks(); });

describe('optional REST bodies', () => {
  beforeEach(() => {
    vi.spyOn(limits, 'hitLimit').mockResolvedValue(false);
    vi.spyOn(auth, 'authenticate').mockResolvedValue({ profile, kind: 'eval' });
    vi.spyOn(orders, 'cancelOrder').mockResolvedValue(cancelled);
    vi.spyOn(checkout, 'previewOrder').mockRejectedValue(new AppError('CART_EMPTY'));
    vi.spyOn(cart, 'clearCart').mockResolvedValue(undefined);
  });
  const routes = [
    { handler: cancel, method: 'POST', path: '/api/orders/example/cancel', status: 200 },
    { handler: preview, method: 'POST', path: '/api/orders/preview', status: 409 },
    { handler: clear, method: 'DELETE', path: '/api/cart', status: 200 },
  ];
  function request(path: string, method: string, body?: string) {
    return new Request(`http://twiggy.test${path}`, { method, headers: { authorization: 'Bearer test' }, body });
  }

  it.each(routes)('accepts an empty, non-null body on $method $path', async ({ handler, method, path, status }) => {
    const req = request(path, method, '');
    expect(req.body).not.toBeNull();
    expect((await handler(req, context)).status).toBe(status);
  });

  it.each(routes)('accepts an absent body on $method $path', async ({ handler, method, path, status }) => {
    expect((await handler(request(path, method), context)).status).toBe(status);
  });

  it('returns not found for another user’s order even with an empty stream body', async () => {
    vi.mocked(orders.cancelOrder).mockRejectedValue(new AppError('NOT_FOUND', 'Order not found.'));
    const response = await cancel(request('/api/orders/example/cancel', 'POST', ''), context);
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ error: { code: 'NOT_FOUND' } });
  });

  it.each(routes)('still rejects malformed JSON on $method $path', async ({ handler, method, path }) => {
    const response = await handler(request(path, method, '{'), context);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: 'INVALID_INPUT' } });
  });

  it.each(routes)('still rejects unknown fields on $method $path', async ({ handler, method, path }) => {
    expect((await handler(request(path, method, '{"user_id":"forged"}'), context)).status).toBe(400);
  });
});

describe('browser Origin checks', () => {
  const target = '127.0.0.1:3215';
  const wrapped = route(async () => Response.json({ ok: true }));

  it.each(['/api/demo', '/api/auth/signup', '/api/auth/login', '/api/cart'])('matches Host even when Next normalises req.url on %s', async (path) => {
    const req = new Request(`http://localhost:3000${path}`, { method: 'POST', headers: { host: target, origin: `http://${target}`, cookie: 'twg_session=test' } });
    expect((await wrapped(req, context)).status).toBe(200);
  });

  it('refuses a foreign Origin even when it matches the normalised req.url', async () => {
    const req = new Request('http://foreign.test/api/demo', { method: 'POST', headers: { host: target, origin: 'http://foreign.test' } });
    expect((await wrapped(req, context)).status).toBe(403);
  });

  it.each([undefined, 'null', 'invalid', `http://${target}/path`, `http://user@${target}`, `http://${target}?bad`, `file://${target}`])('refuses missing or malformed Origin %s', async (origin) => {
    const req = new Request('http://localhost:3000/api/demo', { method: 'POST', headers: { host: target, ...(origin === undefined ? {} : { origin }) } });
    expect((await wrapped(req, context)).status).toBe(403);
  });

  it('refuses a missing Host instead of falling back to req.url', async () => {
    const req = new Request(`http://${target}/api/demo`, { method: 'POST', headers: { origin: `http://${target}` } });
    expect((await wrapped(req, context)).status).toBe(403);
  });
});

it('exports a handler with a required Next route context', () => {
  expectTypeOf<Parameters<RouteHandler>[1]>().toEqualTypeOf<{ params: Promise<Record<string, string>> }>();
});
