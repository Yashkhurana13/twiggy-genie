import { afterEach, expect, it, vi } from 'vitest';
import * as handlers from '@/app/api/[...path]/route';

afterEach(() => { vi.restoreAllMocks(); });

it.each(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'] as const)('%s returns a side-effect-free API 404 regardless of Origin', async (method) => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  for (const origin of [undefined, 'https://twiggy.test', 'https://elsewhere.test', 'null', 'invalid']) {
    for (const path of ['demo', 'session', 'missing/nested']) {
      const headers = new Headers({ host: 'twiggy.test', cookie: 'twg_session=invalid' });
      if (origin !== undefined) headers.set('origin', origin);
      const request = new Request(`https://twiggy.test/api/${path}`, {
        method, headers, ...(['GET', 'HEAD'].includes(method) ? {} : { body: '{invalid JSON' }),
      });
      const response = await handlers[method](request);
      expect(response.status).toBe(404);
      expect(response.headers.get('content-type')).toContain('application/json');
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(response.headers.get('x-request-id')).toBeTruthy();
      expect(response.headers.get('set-cookie')).toBeNull();
      expect(request.bodyUsed).toBe(false);
      if (method === 'HEAD') {
        expect(response.body).toBeNull();
        expect(await response.text()).toBe('');
      } else {
        expect(await response.json()).toEqual({ error: {
          code: 'NOT_FOUND', message: expect.any(String), next_step: expect.any(String),
        } });
      }
    }
  }
});
