import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as auth from '@/core/auth';
import * as limits from '@/core/rate-limit';
import * as browse from '@/core/browse';
import { GET as list } from '@/app/api/browse/route';
import { GET as menu } from '@/app/api/browse/[id]/route';
import { GET as privateList } from '@/app/api/restaurants/route';
import { optionalUser, route } from '@/lib/http';
import { profile, restaurant, dish } from '../components/fixtures';

const context = { params: Promise.resolve({ id: 'R1' }) };
const result = { signed_in: false, city: 'Bengaluru' as const, restaurants: [], reason: null };
const request = (query = '', cookie?: string) => new Request(`http://twiggy.test/api/browse${query}`, {
  headers: { 'x-forwarded-for': '192.0.2.5, 192.0.2.6', ...(cookie ? { cookie } : {}) },
});
beforeEach(() => {
  vi.spyOn(auth, 'authenticate').mockResolvedValue(null);
  vi.spyOn(limits, 'hitLimit').mockResolvedValue(false);
  vi.spyOn(browse, 'browseRestaurants').mockResolvedValue(result);
  vi.spyOn(browse, 'browseMenu').mockResolvedValue({ signed_in: false, profile_rules: null, restaurant, dishes: [{ ...dish, eta_minutes: 15 }], hidden_by_reason: { DIET_BLOCKED: 0, ALLERGEN_BLOCKED: 0 } });
});
afterEach(() => vi.restoreAllMocks());

it.each([undefined, 'twg_session=bad', 'twg_session=%ZZ'])('serves guests with absent or invalid cookies: %s', async (cookie) => {
  const response = await list(request('', cookie), context);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual(result);
  expect(limits.hitLimit).toHaveBeenCalledWith('browse:ip:192.0.2.5', 300, 600_000);
  expect(browse.browseRestaurants).toHaveBeenCalledWith(null, {});
  expect(response.headers.get('cache-control')).toBe('no-store');
});

it('uses only a valid session and charges the shared user limit once', async () => {
  vi.mocked(auth.authenticate).mockResolvedValue({ profile, kind: 'session' });
  const handler = route(async req => Response.json({ signed_in: (await optionalUser(req)) !== null }));
  expect(await (await handler(request('', 'twg_session=valid'), context)).json()).toEqual({ signed_in: true });
  expect(limits.hitLimit).toHaveBeenCalledExactlyOnceWith(`requests:user:${profile.userId}`, 600, 600_000);
});

it('does not treat a non-session token in a cookie as signed in', async () => {
  vi.mocked(auth.authenticate).mockResolvedValue({ profile, kind: 'mcp' });
  await list(request('', 'twg_session=token'), context);
  expect(browse.browseRestaurants).toHaveBeenCalledWith(null, {});
});

it.each(['?unknown=1', '?__proto__=x', '?constructor=x', '?q=a&q=b', '?city=Mumbai&city=Delhi', '?q=' + 'a'.repeat(101), '?veg_only=yes', '?veg_only=', '?min_rating=', '?min_rating=NaN', '?min_rating=6', '?max_eta_minutes=-1', '?max_eta_minutes=1.5', '?city=unknown'])('rejects invalid browsing query %s', async query => {
  expect((await list(request(query), context)).status).toBe(400);
  expect(browse.browseRestaurants).not.toHaveBeenCalled();
});

it('parses all supported filters without coercing false to true', async () => {
  await list(request('?city=Mumbai&q=dosa&cuisine=South%20Indian&veg_only=false&min_rating=4.2&max_eta_minutes=30'), context);
  expect(browse.browseRestaurants).toHaveBeenCalledWith(null, { city: 'Mumbai', q: 'dosa', cuisine: 'South Indian', veg_only: false, min_rating: 4.2, max_eta_minutes: 30 });
});

it.each([list, menu])('returns 429 and retry-after before catalogue work when the guest limit is exhausted', async handler => {
  vi.mocked(limits.hitLimit).mockResolvedValue(true);
  const response = await handler(request(), context);
  expect(response.status).toBe(429);
  expect(response.headers.get('retry-after')).toBe('600');
  expect(browse.browseRestaurants).not.toHaveBeenCalled();
  expect(browse.browseMenu).not.toHaveBeenCalled();
});

it('never downgrades an exhausted valid session to a guest', async () => {
  vi.mocked(auth.authenticate).mockResolvedValue({ profile, kind: 'session' });
  vi.mocked(limits.hitLimit).mockResolvedValue(true);
  expect((await list(request('', 'twg_session=valid'), context)).status).toBe(429);
  expect(limits.hitLimit).toHaveBeenCalledTimes(1);
});

it('keeps the existing restaurants endpoint authenticated', async () => {
  expect((await privateList(request(), context)).status).toBe(401);
});

it('rejects every query parameter on a menu', async () => {
  expect((await menu(request('?q=dosa'), context)).status).toBe(400);
  expect(browse.browseMenu).not.toHaveBeenCalled();
});

it('admits exactly 300 requests per guest IP in one window', async () => {
  const counts = new Map<string, number>();
  vi.mocked(limits.hitLimit).mockImplementation(async (key, max) => {
    const next = (counts.get(key) ?? 0) + 1;
    counts.set(key, next);
    return next > max;
  });
  for (let i = 0; i < 300; i++) expect((await list(request(), context)).status).toBe(200);
  const limited = await menu(request(), context);
  expect(limited.status).toBe(429);
  expect(limited.headers.get('retry-after')).toBe('600');
  expect((await list(new Request('http://twiggy.test/api/browse', { headers: { 'x-forwarded-for': '192.0.2.10' } }), context)).status).toBe(200);
});

it('does not hide an authentication service failure by treating the request as a guest', async () => {
  vi.mocked(auth.authenticate).mockRejectedValue(new Error('Database unavailable'));
  vi.spyOn(console, 'error').mockImplementation(() => {});
  expect((await list(request('', 'twg_session=token'), context)).status).toBe(500);
});
