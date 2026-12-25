import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { headers } from 'next/headers';
import robots from '@/app/robots';
import sitemap from '@/app/sitemap';
import manifest from '@/app/manifest';
import restaurants from '../../data/restaurants.json';

vi.mock('@/db/client', () => { throw new Error('Crawler metadata must not load the database'); });
vi.mock('next/headers', () => ({ headers: vi.fn() }));
beforeEach(() => {
  vi.stubEnv('VERCEL_PROJECT_PRODUCTION_URL', '');
  vi.mocked(headers).mockResolvedValue(new Headers({ host: 'twiggy.test', 'x-forwarded-proto': 'https' }) as Awaited<ReturnType<typeof headers>>);
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

it('allows public pages and excludes private flows and machine endpoints', async () => {
  expect(await robots()).toEqual({
    rules: { userAgent: '*', allow: '/', disallow: ['/api', '/mcp', '/cart', '/orders', '/account', '/signin'] },
    sitemap: 'https://twiggy.test/sitemap.xml',
  });
});
it('lists only home, credits and every committed restaurant with no database dependency', async () => {
  const result = await sitemap();
  expect(result.map(entry => entry.url)).toEqual([
    'https://twiggy.test/', 'https://twiggy.test/credits',
    ...restaurants.map(restaurant => `https://twiggy.test/restaurants/${restaurant.id}`),
  ]);
  expect(new Set(result.map(entry => entry.url)).size).toBe(result.length);
});
it('uses the production origin when available, even on a preview request', async () => {
  vi.stubEnv('VERCEL_PROJECT_PRODUCTION_URL', 'twiggy.vercel.app');
  expect((await sitemap())[0].url).toBe('https://twiggy.vercel.app/');
  expect((await robots()).sitemap).toBe('https://twiggy.vercel.app/sitemap.xml');
});
it('falls back to localhost without settings or a request host', async () => {
  vi.mocked(headers).mockResolvedValue(new Headers() as Awaited<ReturnType<typeof headers>>);
  expect((await sitemap())[0].url).toBe('http://localhost:3000/');
});
it('keeps the request port and rejects malformed origins', async () => {
  vi.mocked(headers).mockResolvedValue(new Headers({ host: 'localhost:3215', 'x-forwarded-proto': 'http' }) as Awaited<ReturnType<typeof headers>>);
  expect((await sitemap())[0].url).toBe('http://localhost:3215/');
  vi.stubEnv('VERCEL_PROJECT_PRODUCTION_URL', 'https://user:password@bad.test/');
  vi.mocked(headers).mockResolvedValue(new Headers({ host: 'bad.test/path' }) as Awaited<ReturnType<typeof headers>>);
  expect((await sitemap())[0].url).toBe('http://localhost:3000/');
});
it('provides install metadata and real PNG routes, including a maskable icon', async () => {
  const result = manifest();
  expect(result).toMatchObject({ name: 'Twiggy', short_name: 'Twiggy', start_url: '/', scope: '/', display: 'standalone', theme_color: '#4A2052' });
  expect(result.icons).toEqual([
    { src: '/app-icons/192', sizes: '192x192', type: 'image/png', purpose: 'any' },
    { src: '/app-icons/512', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
  ]);
});
