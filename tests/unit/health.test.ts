import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { db } from '@/db/client';
import { GET } from '@/app/api/health/route';

vi.mock('@/db/client', () => ({ db: { execute: vi.fn() } }));
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
const request = () => new Request('https://twiggy.test/api/health');

it('reports success only when the database answers and clears its deadline', async () => {
  vi.mocked(db.execute).mockResolvedValue({ rows: [] } as never);
  const response = await GET(request());
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ ok: true });
  expect(db.execute).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});
it('reports a database rejection as 503 without leaking details', async () => {
  vi.mocked(db.execute).mockRejectedValue(Object.assign(new Error('private-database-address'), { code: '08006' }));
  const output = vi.spyOn(console, 'error').mockImplementation(() => {});
  const response = await GET(request());
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({ ok: false });
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(JSON.parse(output.mock.calls[0][0])).toMatchObject({ event: 'health.error', status: 'Error', code: '08006', request_id: response.headers.get('x-request-id') });
  expect(JSON.stringify(output.mock.calls)).not.toContain('private');
  expect(vi.getTimerCount()).toBe(0);
});
it('returns 503 at three seconds even when the database never settles', async () => {
  vi.mocked(db.execute).mockReturnValue(new Promise(() => {}) as never);
  const output = vi.spyOn(console, 'error').mockImplementation(() => {});
  let settled = false;
  const pending = GET(request()).then(response => { settled = true; return response; });
  await vi.advanceTimersByTimeAsync(2999);
  expect(settled).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  const response = await pending;
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({ ok: false });
  expect(JSON.parse(output.mock.calls[0][0])).toMatchObject({ event: 'health.error', status: 'TimeoutError', request_id: response.headers.get('x-request-id') });
  expect(vi.getTimerCount()).toBe(0);
});
it('handles a late database rejection after the timeout', async () => {
  let reject!: (error: Error) => void;
  vi.mocked(db.execute).mockReturnValue(new Promise((_, fail) => { reject = fail; }) as never);
  const output = vi.spyOn(console, 'error').mockImplementation(() => {});
  const pending = GET(request());
  await vi.advanceTimersByTimeAsync(3000);
  expect((await pending).status).toBe(503);
  reject(new Error('private late error'));
  await vi.advanceTimersByTimeAsync(0);
  expect(output).toHaveBeenCalledTimes(1);
});
