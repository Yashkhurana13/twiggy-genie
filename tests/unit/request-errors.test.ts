import { afterEach, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { AppError } from '@/core/errors';
import { route } from '@/lib/http';
import { log } from '@/lib/log';

const context = { params: Promise.resolve({}) };
afterEach(() => vi.restoreAllMocks());
it.each([
  { error: new AppError('UNAUTHENTICATED'), status: 401, code: 'UNAUTHENTICATED' },
  { error: new AppError('RATE_LIMITED'), status: 429, code: 'RATE_LIMITED' },
  { error: new SyntaxError('private payload'), status: 400, code: 'INVALID_INPUT' },
  { error: z.string().safeParse(1).error, status: 400, code: 'INVALID_INPUT' },
  { error: Object.assign(new TypeError('secret@example.test'), { code: '23505' }), status: 500, code: 'INTERNAL_ERROR' },
])('correlates API $status responses and logs only non-401 errors', async ({ error, status, code }) => {
  const lines: string[] = [];
  vi.spyOn(console, 'warn').mockImplementation(line => { lines.push(line); });
  vi.spyOn(console, 'error').mockImplementation(line => { lines.push(line); });
  const wrapped = route(async () => { throw error; });
  const response = await wrapped(new Request('https://twiggy.test/api/cart?token=private', { headers: { 'x-vercel-id': 'iad1::abcde-1735000000000-12345678abcd' } }), context);
  expect(response.status).toBe(status);
  expect(await response.json()).toMatchObject({ error: { code } });
  expect(response.headers.get('x-request-id')).toBe('iad1::abcde-1735000000000-12345678abcd');
  expect(response.headers.get('cache-control')).toBe('no-store');
  if (status === 401) {
    expect(lines).toEqual([]);
  } else {
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0])).toMatchObject({ event: 'http.error', request_id: response.headers.get('x-request-id'), route: '/api' });
    if (status === 500) expect(JSON.parse(lines[0])).toMatchObject({ status: 'TypeError', code: '23505' });
    expect(lines[0]).not.toMatch(/secret|private|payload|token/);
  }
});
it('correlates origin rejections and replaces a forged request id', async () => {
  const output = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const wrapped = route(async () => Response.json({ ok: true }));
  const response = await wrapped(new Request('https://twiggy.test/api/auth/login', { method: 'POST', headers: { host: 'twiggy.test', origin: 'https://foreign.test', 'x-vercel-id': 'secret', 'x-request-id': 'forged' } }), context);
  expect(response.status).toBe(403);
  expect(response.headers.get('x-request-id')).toMatch(/^[a-f0-9-]{36}$/);
  expect(JSON.parse(output.mock.calls[0][0]).request_id).toBe(response.headers.get('x-request-id'));
});
it('correlates error Responses returned directly by a handler', async () => {
  const output = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const response = await route(async () => Response.json({ ok: false }, { status: 503 }))(new Request('https://twiggy.test/api/example'), context);
  expect(response.status).toBe(503);
  expect(response.headers.get('x-request-id')).toMatch(/^[a-f0-9-]{36}$/);
  expect(JSON.parse(output.mock.calls[0][0])).toMatchObject({ request_id: response.headers.get('x-request-id'), status: 503 });
});

it('attaches the API request id to nested model logs without passing it through business logic', async () => {
  const output = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const response = await route(async () => {
    await Promise.resolve();
    log('warn', 'model.error', { model: 'other' });
    return Response.json({ ok: false }, { status: 409 });
  })(new Request('https://twiggy.test/api/chat'), context);
  expect(output).toHaveBeenCalledTimes(2);
  for (const [line] of output.mock.calls) expect(JSON.parse(line).request_id).toBe(response.headers.get('x-request-id'));
});
