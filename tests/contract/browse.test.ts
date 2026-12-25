import { beforeAll, describe, expect, it } from 'vitest';
import { BrowseMenuOut, BrowseOut } from '@/core/schemas';
import { contractApp } from '../helpers/app';
import { sessionToken } from '../helpers/contract';

function expectPublic(value: unknown): void {
  if (Array.isArray(value)) { value.forEach(expectPublic); return; }
  if (value === null || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    expect(['raw_description', 'lat', 'lng', 'latitude', 'longitude', 'coordinates', 'user_id', 'userId']).not.toContain(key);
    expectPublic(child);
  }
}

describe('public browsing over HTTP', () => {
  let url: string;
  beforeAll(async () => { url = (await contractApp()).url; });

  it.each([undefined, 'twg_session=bad', 'twg_session=%ZZ'])('serves a public list and menu with cookie %s', async cookie => {
    const headers = cookie ? { cookie } : undefined;
    const response = await fetch(new URL('/api/browse', url), { headers });
    expect(response.status).toBe(200);
    const body = await response.json();
    expectPublic(body);
    const result = BrowseOut.parse(body);
    expect(result.signed_in).toBe(false);
    expect(result.city).toBe('Bengaluru');
    expect(result.restaurants.length).toBeGreaterThan(0);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const menuResponse = await fetch(new URL(`/api/browse/${result.restaurants[0].restaurant.id}`, url), { headers });
    expect(menuResponse.status).toBe(200);
    const menuBody = await menuResponse.json();
    expectPublic(menuBody);
    expect(BrowseMenuOut.parse(menuBody)).toMatchObject({ signed_in: false, profile_rules: null });
  });

  it('applies a valid website session and returns only safe Jain dishes', async () => {
    const token = await sessionToken(url);
    const headers = { cookie: `twg_session=${token}` };
    // The shared sign-in starts nonveg; keep exercising saved Jain restrictions.
    const saved = await fetch(new URL('/api/me', url), {
      method: 'PATCH', headers: { ...headers, origin: new URL(url).origin, 'content-type': 'application/json' },
      body: JSON.stringify({ diet: 'jain', allergens: [] }),
    });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({ diet: 'jain', allergens: [] });
    const response = await fetch(new URL('/api/browse?city=Mumbai&q=food', url), { headers });
    expect(response.status).toBe(200);
    const result = BrowseOut.parse(await response.json());
    expect(result.signed_in).toBe(true);
    expect(result.city).toBe('Bengaluru');
    expect(result.restaurants.length).toBeGreaterThan(0);
    expectPublic(result);
    const menu = BrowseMenuOut.parse(await (await fetch(new URL(`/api/browse/${result.restaurants[0].restaurant.id}`, url), { headers })).json());
    expect(menu.profile_rules).toEqual({ diet: 'jain', allergens: [] });
    expect(menu.dishes.every(d => d.jain_friendly)).toBe(true);
    expectPublic(menu);
  });

  it('ignores the __proto__ query parameter over HTTP', async () => {
    // Next.js drops __proto__ query parameters before the route sees them.
    const response = await fetch(new URL('/api/browse?__proto__=x', url));
    const baseline = await fetch(new URL('/api/browse', url));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(await baseline.json());
  });

  it.each(['/api/browse?unknown=1', '/api/browse?constructor=x', '/api/browse?q=a&q=b', '/api/browse?veg_only=maybe', '/api/browse?min_rating=', '/api/browse?max_eta_minutes=1.5', '/api/browse?q=' + 'a'.repeat(101), '/api/browse/R001?unknown=1'])('rejects unsupported or malformed query parameters: %s', async path => {
    const response = await fetch(new URL(path, url));
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: 'INVALID_INPUT' } });
  });

  it('returns 404 for a missing restaurant and keeps /api/restaurants authenticated', async () => {
    expect((await fetch(new URL('/api/browse/missing', url))).status).toBe(404);
    expect((await fetch(new URL('/api/restaurants', url))).status).toBe(401);
  });
});
