import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as auth from '@/core/auth';
import * as users from '@/core/users';
import * as limits from '@/core/rate-limit';
import { db } from '@/db/client';
import { requireUser, route } from '@/lib/http';
import { GET as me, PATCH as updateMe } from '@/app/api/me/route';
import { GET as listTokens, POST as createToken } from '@/app/api/tokens/route';
import { DELETE as revokeToken } from '@/app/api/tokens/[id]/route';
import { POST as logout } from '@/app/api/auth/logout/route';

const profile = { userId: 'test-user', name: 'Test', diet: 'nonveg' as const, allergens: ['peanut' as const], defaultBudget: null, city: 'Bengaluru' as const, lat: 12.97, lng: 77.59, addressText: 'Home' };
const context = { params: Promise.resolve({ id: '550e8400-e29b-41d4-a716-446655440000' }) };
const kinds = ['session', 'mcp', 'eval', 'internal'] as const;
const actions = [
  { handler: updateMe, path: '/api/me', method: 'PATCH', body: { allergens: [] }, status: 200 },
  { handler: listTokens, path: '/api/tokens', method: 'GET', status: 200 },
  { handler: createToken, path: '/api/tokens', method: 'POST', body: { label: 'test' }, status: 201 },
  { handler: revokeToken, path: '/api/tokens/example', method: 'DELETE', status: 200 },
  { handler: logout, path: '/api/auth/logout', method: 'POST', status: 200 },
];

function request(path: string, method = 'GET', body?: unknown, transport = 'bearer') {
  return new Request(`https://twiggy.test${path}`, {
    method, headers: { host: 'twiggy.test', origin: 'https://twiggy.test', 'content-type': 'application/json',
      ...(transport === 'cookie' ? { cookie: 'twg_session=test' } : { authorization: 'Bearer test' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

beforeEach(() => {
  vi.spyOn(limits, 'hitLimit').mockResolvedValue(false);
  vi.spyOn(auth, 'issueToken').mockResolvedValue('twg_new');
  vi.spyOn(users, 'updateProfile').mockResolvedValue(profile);
  vi.spyOn(db, 'select').mockReturnValue({ from: () => ({ where: async () => [] }) } as unknown as ReturnType<typeof db.select>);
  vi.spyOn(db, 'update').mockReturnValue({ set: () => ({ where: () => ({ returning: async () => [{ id: 'token-id' }] }) }) } as unknown as ReturnType<typeof db.update>);
});
afterEach(() => { vi.restoreAllMocks(); });

describe.each(['bearer', 'cookie'])('scope checks use the kind with %s credentials', (transport) => {
  it.each(kinds)('allows reading /api/me with %s', async (kind) => {
    vi.spyOn(auth, 'authenticate').mockResolvedValue({ profile, kind });
    expect((await me(request('/api/me', 'GET', undefined, transport), context)).status).toBe(200);
  });

  it.each(kinds)('requires a session for profile and credential changes with %s', async (kind) => {
    vi.spyOn(auth, 'authenticate').mockResolvedValue({ profile, kind });
    for (const { handler, path, method, body, status } of actions) {
      const response = await handler(request(path, method, body, transport), context);
      expect(response.status).toBe(kind === 'session' ? status : 403);
      if (kind !== 'session') expect(await response.json()).toMatchObject({ error: { code: 'FORBIDDEN', next_step: expect.stringMatching(/sign in.*website/i) } });
    }
  });
});

it.each(['mcp', 'eval', 'internal', 'unknown'])('the default requireUser policy refuses %s', async (kind) => {
  vi.spyOn(auth, 'authenticate').mockResolvedValue({ profile, kind });
  const handler = route(async (req) => Response.json(await requireUser(req)));
  expect((await handler(request('/test'), context)).status).toBe(403);
});
