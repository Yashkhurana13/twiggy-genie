import { afterEach, expect, it, vi } from 'vitest';
import * as auth from '@/core/auth';
import { POST } from '@/app/mcp/route';

afterEach(() => vi.restoreAllMocks());
it('logs MCP authentication errors with a correlated request id and preserves CORS', async () => {
  const output = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const response = await POST(new Request('https://twiggy.test/mcp', { method: 'POST' }));
  expect(response.status).toBe(401);
  expect(response.headers.get('www-authenticate')).toBe('Bearer');
  expect(response.headers.get('access-control-allow-origin')).toBe('*');
  expect(JSON.parse(output.mock.calls[0][0])).toMatchObject({ event: 'mcp.error', status: 401, request_id: response.headers.get('x-request-id') });
});
it('logs MCP setup failures with only the error name and database code', async () => {
  vi.spyOn(auth, 'authenticate').mockRejectedValue(Object.assign(new TypeError('private-token-email-address'), { code: '08006' }));
  const output = vi.spyOn(console, 'error').mockImplementation(() => {});
  const response = await POST(new Request('https://twiggy.test/mcp', { method: 'POST', headers: { authorization: 'Bearer secret' } }));
  expect(response.status).toBe(500);
  expect(response.headers.get('access-control-allow-origin')).toBe('*');
  expect(output).toHaveBeenCalledTimes(1);
  expect(JSON.parse(output.mock.calls[0][0])).toMatchObject({ event: 'mcp.error', status: 'TypeError', code: '08006', request_id: response.headers.get('x-request-id') });
  expect(JSON.stringify([await response.json(), output.mock.calls])).not.toMatch(/private|secret/);
});
