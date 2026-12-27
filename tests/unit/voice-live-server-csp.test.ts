import { afterEach, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { proxy } from '@/proxy';
import config from '../../next.config';

afterEach(() => vi.unstubAllEnvs());

it.each(['production', 'development'])('allows only self and the Google Live WebSocket in connect-src in %s', mode => {
  vi.stubEnv('NODE_ENV', mode);
  const response = proxy(new NextRequest('https://twiggy.test/'));
  const policy = response.headers.get('content-security-policy')!;
  expect(policy.split('; ').find(directive => directive.startsWith('connect-src '))).toBe("connect-src 'self' wss://generativelanguage.googleapis.com");
  expect(response.headers.get('x-middleware-request-content-security-policy')).toBe(policy);
  expect(policy.split('; ').find(directive => directive.startsWith('worker-src '))).toBe("worker-src 'self' blob:");
  expect(policy).not.toContain('https://generativelanguage.googleapis.com');
});

it('leaves the policy for paths skipped by the proxy unchanged', async () => {
  const rules = await config.headers!();
  expect(rules).toEqual([{ source: '/:path*', headers: expect.arrayContaining([{ key: 'Content-Security-Policy', value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'" }]) }]);
  expect(proxy(new NextRequest('https://twiggy.test/api/voice/live')).headers.has('content-security-policy')).toBe(false);
});
