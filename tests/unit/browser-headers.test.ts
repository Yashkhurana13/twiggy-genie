import { beforeAll, describe, expect, it } from 'vitest';
import loadConfig from 'next/dist/server/config';
import { PHASE_PRODUCTION_BUILD } from 'next/constants';
import { getPathMatch } from 'next/dist/shared/lib/router/utils/path-match';

describe('browser response headers', () => {
  let config: Awaited<ReturnType<typeof loadConfig>>;
  beforeAll(async () => { config = await loadConfig(PHASE_PRODUCTION_BUILD, process.cwd(), { silent: true }); });
  it('does not advertise the server framework', () => { expect(config.poweredByHeader).toBe(false); });
  it.each(['/', '/api/chat', '/mcp'])('protects %s through the Next response configuration', async path => {
    const rules = await config.headers?.() ?? [];
    const headers = new Headers(rules.filter(rule => getPathMatch(rule.source)(path))
      .flatMap(rule => rule.headers.map(({ key, value }): [string, string] => [key, value])));
    expect(Object.fromEntries(headers)).toMatchObject({
      'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY',
      'referrer-policy': 'strict-origin-when-cross-origin',
      'permissions-policy': 'microphone=(self), camera=(), geolocation=()',
      'content-security-policy': "frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'",
    });
    expect(headers.has('access-control-allow-origin')).toBe(false);
  });
});
