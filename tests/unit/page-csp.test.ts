import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { unstable_doesMiddlewareMatch } from 'next/experimental/testing/server';
import { config, proxy } from '@/proxy';

afterEach(() => vi.unstubAllEnvs());
const request = (path = '/', headers?: HeadersInit) => new NextRequest(`https://twiggy.test${path}`, { headers });
const nonce = (response: Response) => response.headers.get('content-security-policy')!.match(/'nonce-([^']+)'/)![1];

describe('page CSP', () => {
  it('uses the production source restrictions and forwards them to the renderer', () => {
    vi.stubEnv('NODE_ENV', 'production');
    const response = proxy(request());
    const value = nonce(response);
    expect(response.headers.get('content-security-policy')).toBe([
      "default-src 'self'", `script-src 'self' 'nonce-${value}' 'strict-dynamic'`,
      "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:", "font-src 'self'",
      "connect-src 'self' wss://generativelanguage.googleapis.com", "media-src 'self' blob:", "worker-src 'self' blob:",
      "frame-ancestors 'none'", "base-uri 'self'", "object-src 'none'", "form-action 'self'",
    ].join('; '));
    expect(response.headers.get('x-middleware-request-content-security-policy')).toBe(response.headers.get('content-security-policy'));
    expect(response.headers.get('x-middleware-request-x-nonce')).toBe(value);
  });
  it('generates fresh nonces and replaces both forged nonce and CSP request headers', () => {
    const first = proxy(request('/', { 'x-nonce': 'forged', 'content-security-policy': "script-src 'nonce-forged'" }));
    const second = proxy(request());
    expect(nonce(first)).not.toBe(nonce(second));
    expect(nonce(first)).not.toBe('forged');
    expect(first.headers.get('x-middleware-request-x-nonce')).toBe(nonce(first));
    expect(first.headers.get('x-middleware-request-content-security-policy')).not.toContain('forged');
  });
  it('allows eval only in development', () => {
    vi.stubEnv('NODE_ENV', 'development');
    expect(proxy(request()).headers.get('content-security-policy')).toContain("'unsafe-eval'");
    vi.stubEnv('NODE_ENV', 'production');
    expect(proxy(request()).headers.get('content-security-policy')).not.toContain("'unsafe-eval'");
  });
  it.each(['/api', '/api/health', '/api/orders/123/events', '/mcp', '/mcp/tools', '/_next/static/test.js', '/icon.svg', '/food/dosa.webp'])('leaves %s headers untouched and excludes it from matching', path => {
    const response = proxy(request(path));
    expect(response.headers.has('content-security-policy')).toBe(false);
    expect(response.headers.has('x-middleware-override-headers')).toBe(false);
    expect(unstable_doesMiddlewareMatch({ config, url: `https://twiggy.test${path}` })).toBe(false);
  });
  it.each(['/', '/credits', '/cart', '/account', '/orders', '/signin', '/restaurants/R001', '/missing-page', '/apiary', '/mcp-help', '/missing.html', '/restaurants/unknown.id'])('protects page %s including prefetch requests', path => {
    expect(unstable_doesMiddlewareMatch({ config, url: `https://twiggy.test${path}`, headers: { 'next-router-prefetch': '1' } })).toBe(true);
    expect(proxy(request(path)).headers.has('content-security-policy')).toBe(true);
  });
});
