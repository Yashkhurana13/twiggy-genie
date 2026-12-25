import { afterEach, expect, expectTypeOf, it, vi } from 'vitest';
import { errorFields, log, modelFields, requestId, withRequestLog } from '@/lib/log';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });
it('accepts voice events, error codes and models', () => {
  const output = vi.spyOn(console, 'warn').mockImplementation(() => {});
  for (const code of ['VOICE_UNAVAILABLE', 'PAYLOAD_TOO_LARGE', 'UNSUPPORTED_MEDIA_TYPE']) {
    Reflect.apply(log, null, ['warn', 'voice.error', { code }]);
  }
  for (const model of ['whisper-large-v3', 'whisper-large-v3-turbo', 'gemini-3.8-flash-lite-tts', 'gemini-3.8-flash-tts', 'gemini-3.1-flash-tts-preview']) {
    Reflect.apply(log, null, ['warn', 'voice.error', { model }]);
    expect(modelFields(`google:${model}`).model).toBe(model);
  }
  expect(output).toHaveBeenCalledTimes(8);
});
it('replaces invalid production entries with a safe record without exposing any input', () => {
  vi.stubEnv('NODE_ENV', 'production');
  const output = vi.spyOn(console, 'error').mockImplementation(() => {});
  expect(() => Reflect.apply(log, null, ['private-level', 'private-event', { message: 'private-message' }, 'private-id'])).not.toThrow();
  expect(JSON.parse(output.mock.calls[0][0])).toEqual({ level: 'error', event: 'http.error', code: 'INTERNAL_ERROR' });
});
it('does not let a broken production log sink fail a response', () => {
  vi.stubEnv('NODE_ENV', 'production');
  vi.spyOn(console, 'warn').mockImplementation(() => { throw new Error('sink failed'); });
  vi.spyOn(console, 'error').mockImplementation(() => { throw new Error('sink failed'); });
  expect(() => log('warn', 'http.error', { status: 400 })).not.toThrow();
});
it('writes exactly one JSON line with only approved fields and a request id', () => {
  const output = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const request = new Request('https://twiggy.test/api/cart', { headers: { 'x-vercel-id': 'bom1::iad1::abcde-1735000000000-12345678abcd' } });
  const id = requestId(request);
  log('warn', 'http.error', { route: '/api', status: 401, code: 'UNAUTHENTICATED', duration: 12 }, id);
  expect(output).toHaveBeenCalledTimes(1);
  expect(JSON.parse(output.mock.calls[0][0])).toEqual({ level: 'warn', event: 'http.error', request_id: id, route: '/api', status: 401, code: 'UNAUTHENTICATED', duration: 12 });
  expect(output.mock.calls[0][0].split('\n')).toHaveLength(1);
  expect(id).toBe('bom1::iad1::abcde-1735000000000-12345678abcd');
  expect(requestId(request)).toBe(id);
});
it.each(['', 'customer@example.test', 'secret-token', 'abc\nprivate', 'iad1::not-valid'])('replaces malformed Vercel id %j with a stable request UUID', value => {
  const request = new Request('https://twiggy.test/api/cart', { headers: { 'x-vercel-id': value.replaceAll('\n', ''), 'x-request-id': 'forged' } });
  if (value.includes('\n')) vi.spyOn(request.headers, 'get').mockReturnValue(value);
  const id = requestId(request);
  expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  expect(requestId(request)).toBe(id);
  expect(requestId(new Request(request))).not.toBe(id);
});
it.each([
  { message: 'private' }, { email: 'private@example.test' }, { address: 'Home' }, { token: 'secret' },
  { status: 'raw error message' }, { route: '/api/orders/customer@example.test' },
  { code: 'password is private' }, { code: 'TOKEN' }, { model: 'secret-token' }, { provider: 'private' },
  { duration: Infinity }, { status: { message: 'private' } },
])('refuses unsafe fields at runtime: %j', fields => {
  const output = vi.spyOn(console, 'error').mockImplementation(() => {});
  // Deliberately cross the runtime boundary like untyped JavaScript could.
  expect(() => Reflect.apply(log, null, ['error', 'http.error', fields])).toThrow();
  expect(output).not.toHaveBeenCalled();
});
it('refuses unsafe fields, events and ids at the typed boundary', () => {
  expectTypeOf<Parameters<typeof log>[2]>().not.toHaveProperty('message');
  expectTypeOf<Parameters<typeof log>[2]>().not.toHaveProperty('email');
  const output = vi.spyOn(console, 'error').mockImplementation(() => {});
  expect(() => Reflect.apply(log, null, ['error', 'private@example.test', {}])).toThrow();
  expect(() => Reflect.apply(log, null, ['error', 'http.error', {}, 'secret-token'])).toThrow();
  expect(output).not.toHaveBeenCalled();
});
it('extracts only a recognized error name and database code, including wrapped query errors', () => {
  const cause = Object.assign(new Error('email=private@example.test password=secret'), { code: '23505' });
  const error = new Error('query contains private data', { cause });
  expect(errorFields(error)).toEqual({ status: 'Error', code: '23505' });
  expect(errorFields({ name: 'private@example.test', code: 'secret-token', message: 'private' })).toEqual({ status: 'UnknownError' });
});
it('keeps unknown model configuration out of logs', () => {
  expect(modelFields('google:gemini-3.5-flash-lite')).toEqual({ provider: 'google', model: 'gemini-3.5-flash-lite' });
  expect(modelFields('private@example.test')).toEqual({ model: 'other' });
});

it('carries request ids through asynchronous work and isolates concurrent requests', async () => {
  const output = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const first = new Request('https://twiggy.test/api/chat');
  const second = new Request('https://twiggy.test/api/chat');
  await Promise.all([first, second].map((request, index) => withRequestLog(request, async () => {
    await Promise.resolve();
    log('warn', 'model.error', { duration: index });
  })));
  const records = output.mock.calls.map(([line]) => JSON.parse(line));
  expect(records.find(record => record.duration === 0).request_id).toBe(requestId(first));
  expect(records.find(record => record.duration === 1).request_id).toBe(requestId(second));
  expect(requestId(first)).not.toBe(requestId(second));
  log('warn', 'model.error');
  expect(JSON.parse(output.mock.calls[2][0])).not.toHaveProperty('request_id');
});

it('preserves the lowercase database error name used by node-postgres', () => {
  const error = Object.assign(new Error('private connection data'), { name: 'error', code: '08006' });
  expect(errorFields(error)).toEqual({ status: 'error', code: '08006' });
});
