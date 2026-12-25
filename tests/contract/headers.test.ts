import { beforeAll, describe, expect, it } from 'vitest';
import { contractApp } from '../helpers/app';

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
    expect(response.headers.get('content-security-policy')).toBe("frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'");
    expect(response.headers.has('x-powered-by')).toBe(false);
    if (path === '/mcp') {
      expect(response.headers.get('access-control-allow-origin')).toBe('*');
      expect(response.headers.get('access-control-allow-methods')).toBe('POST, OPTIONS');
      expect(response.headers.get('access-control-allow-headers')).toContain('Authorization');
    }
    await response.arrayBuffer();
  });
});
