import { beforeAll, describe, expect, it } from 'vitest';
import { contractApp } from '../helpers/app';

const staticPolicy = "frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'";
function pagePolicy(response: Response): string {
  const policy = response.headers.get('content-security-policy') ?? '';
  const nonce = policy.match(/'nonce-([^']+)'/)?.[1];
  expect(nonce).toBeTruthy();
  expect(policy.split('; ').sort()).toEqual([
    "default-src 'self'", `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'`,
    "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:", "font-src 'self'",
    "connect-src 'self' wss://generativelanguage.googleapis.com", "media-src 'self' blob:", "worker-src 'self' blob:",
    "frame-ancestors 'none'", "base-uri 'self'", "object-src 'none'", "form-action 'self'",
  ].sort());
  return nonce!;
}

describe('browser headers over HTTP', () => {
  let url: string;
  beforeAll(async () => { ({ url } = await contractApp()); });
  it.each([
    { path: '/', method: 'GET', status: 200 },
    { path: '/api/chat', method: 'GET', status: 401 },
    { path: '/mcp', method: 'POST', status: 401 },
    { path: '/mcp', method: 'OPTIONS', status: 204 },
  ])('protects $method $path while preserving MCP CORS', async ({ path, method, status }) => {
    const response = await fetch(new URL(path, url), { method });
    expect(response.status).toBe(status);
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.get('x-frame-options')).toBe('DENY');
    expect(response.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
    expect(response.headers.get('permissions-policy')).toBe('microphone=(self), camera=(), geolocation=()');
    if (path === '/') pagePolicy(response);
    else expect(response.headers.get('content-security-policy')).toBe(staticPolicy);
    expect(response.headers.has('x-powered-by')).toBe(false);
    if (path === '/mcp') {
      expect(response.headers.get('access-control-allow-origin')).toBe('*');
      expect(response.headers.get('access-control-allow-methods')).toBe('POST, OPTIONS');
      expect(response.headers.get('access-control-allow-headers')).toContain('Authorization');
    }
    if (path.startsWith('/api') && status >= 400) expect(response.headers.get('x-request-id')).toBeTruthy();
    await response.arrayBuffer();
  });

  it.each(['/', '/credits', '/cart', '/orders', '/account', '/signin', '/settings', '/chat',
    '/restaurants/R001', '/restaurants/unknown.id', '/orders/550e8400-e29b-41d4-a716-446655440000',
    '/missing-page', '/missing.html',
  ])('renders every script tag with the request nonce on %s', async path => {
    const response = await fetch(new URL(path, url), { headers: {
      'x-nonce': 'client-forged-nonce', 'content-security-policy': "script-src 'nonce-client-forged-nonce'",
    } });
    expect(response.status).toBe(path.startsWith('/missing') ? 404 : 200);
    const nonce = pagePolicy(response);
    expect(nonce).not.toBe('client-forged-nonce');
    const html = await response.text();
    const scripts = [...html.matchAll(/<script\b[^>]*>/gi)];
    expect(scripts.length).toBeGreaterThan(0);
    for (const [script] of scripts) expect(script.match(/\bnonce=["']([^"']+)["']/i)?.[1], script).toBe(nonce);
  });

  it('uses a different nonce for each uncached page request', async () => {
    const first = await fetch(new URL('/credits', url));
    const second = await fetch(new URL('/credits', url));
    expect(pagePolicy(first)).not.toBe(pagePolicy(second));
    await Promise.all([first.arrayBuffer(), second.arrayBuffer()]);
  });
});
