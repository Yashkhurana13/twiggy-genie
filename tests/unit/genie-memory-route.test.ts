import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { after } from 'next/server';
import * as auth from '@/core/auth';
import * as rate from '@/core/rate-limit';
import * as memory from '@/genie/memory';
import * as conversation from '@/genie/conversation';
import * as engine from '@/genie/engine';
import { POST as chat, DELETE as reset } from '@/app/api/chat/route';
import { ConversationBusy } from '@/genie/conversation';
import { POST as end } from '@/app/api/chat/end/route';
import { GET, DELETE } from '@/app/api/chat/memory/route';
import { DELETE as deleteItem } from '@/app/api/chat/memory/[id]/route';
import { AppError } from '@/core/errors';
import { db } from '@/db/client';
import { POST as logout } from '@/app/api/auth/logout/route';
import { profile } from '../components/fixtures';

vi.mock('next/server', () => ({ after: vi.fn() }));
const context = { params: Promise.resolve({ id: crypto.randomUUID() }) };
const endpoints = [
  { path: '/api/chat/end', method: 'POST', handler: end, status: 202 },
  { path: '/api/chat/memory', method: 'GET', handler: GET, status: 200 },
  { path: '/api/chat/memory', method: 'DELETE', handler: DELETE, status: 200 },
  { path: '/api/chat/memory/id', method: 'DELETE', handler: deleteItem, status: 200 },
];
beforeEach(() => {
  vi.spyOn(auth, 'authenticate').mockResolvedValue({ profile, kind: 'session' });
  vi.spyOn(rate, 'hitLimit').mockResolvedValue(false);
  vi.spyOn(memory, 'readMemory').mockResolvedValue(memory.emptyMemory());
  vi.spyOn(memory, 'closeSession').mockResolvedValue(undefined);
  vi.spyOn(memory, 'forgetMemory').mockResolvedValue(undefined);
  vi.spyOn(memory, 'summarisePending').mockResolvedValue(undefined);
  vi.mocked(after).mockReset();
});
afterEach(() => vi.restoreAllMocks());

describe.each(endpoints)('$method $path', endpoint => {
  it.each(['session', 'eval', 'mcp', 'internal'])('scopes credentials: %s', async kind => {
    vi.mocked(auth.authenticate).mockResolvedValue({ profile, kind });
    const response = await endpoint.handler(new Request(`http://twiggy.test${endpoint.path}`, { method: endpoint.method, headers: { authorization: 'Bearer test' } }), context);
    expect(response.status).toBe(['session', 'eval'].includes(kind) ? endpoint.status : 403);
    expect(response.headers.get('cache-control')).toBe('no-store');
  });
  it('requires authentication', async () => {
    const response = await endpoint.handler(new Request(`http://twiggy.test${endpoint.path}`, { method: endpoint.method }), context);
    expect(response.status).toBe(401); expect(await response.json()).toMatchObject({ error: { code: 'UNAUTHENTICATED' } });
  });
  if (endpoint.method !== 'GET') {
    it('rejects a cookie mutation with a foreign origin', async () => {
      const response = await endpoint.handler(new Request(`http://twiggy.test${endpoint.path}`, { method: endpoint.method, headers: { cookie: 'twg_session=test', host: 'twiggy.test', origin: 'https://evil.test' } }), context);
      expect(response.status).toBe(403);
      expect(memory.forgetMemory).not.toHaveBeenCalled(); expect(memory.closeSession).not.toHaveBeenCalled();
    });
    it('returns the busy error shape', async () => {
      vi.mocked(memory.forgetMemory).mockRejectedValue(new ConversationBusy());
      vi.mocked(memory.closeSession).mockRejectedValue(new ConversationBusy());
      const response = await endpoint.handler(new Request(`http://twiggy.test${endpoint.path}`, { method: endpoint.method, headers: { authorization: 'Bearer test' } }), context);
      expect(response.status).toBe(409); expect(await response.json()).toMatchObject({ error: { code: 'INVALID_INPUT', next_step: expect.any(String) } });
    });
  }
});

it('returns only account-visible memory fields', async () => {
  const row = memory.emptyMemory(); const id = crypto.randomUUID(); const at = new Date().toISOString();
  row.items = [{ id, kind: 'name', text: 'Rahul', at }]; row.pending = [{ at, messages: [{ role: 'user', text: 'unsaved' }] }];
  row.last_chats = [{ at, text: 'Wanted dosa' }];
  vi.mocked(memory.readMemory).mockResolvedValue(row);
  const response = await GET(new Request('http://twiggy.test/api/chat/memory', { headers: { authorization: 'Bearer test' } }), context);
  expect(await response.json()).toEqual({ items: [{ id, kind: 'name', text: 'Rahul' }], last_chats: row.last_chats });
  expect(memory.readMemory).toHaveBeenCalledWith(profile.userId);
});

it('ends with 202 before background summarisation', async () => {
  const response = await end(new Request('http://twiggy.test/api/chat/end', { method: 'POST', headers: { authorization: 'Bearer test', 'x-forwarded-for': '192.0.2.1' } }), context);
  expect(response.status).toBe(202); expect(await response.json()).toEqual({ ok: true });
  expect(memory.closeSession).toHaveBeenCalledWith(profile.userId);
  expect(memory.summarisePending).not.toHaveBeenCalled();
  const callback = vi.mocked(after).mock.calls[0][0];
  if (typeof callback !== 'function') throw new Error('Expected after callback');
  await callback();
  expect(memory.summarisePending).toHaveBeenCalledWith(profile.userId, { ip: '192.0.2.1' });
});

it('rejects fields in the end request', async () => {
  const response = await end(new Request('http://twiggy.test/api/chat/end', { method: 'POST', headers: { authorization: 'Bearer test', 'content-type': 'application/json' }, body: JSON.stringify({ user_id: 'other' }) }), context);
  expect(response.status).toBe(400); expect(memory.closeSession).not.toHaveBeenCalled();
});

it('uses the authenticated user for each deletion and returns 404 for an unowned id', async () => {
  await DELETE(new Request('http://twiggy.test/api/chat/memory', { method: 'DELETE', headers: { authorization: 'Bearer test' } }), context);
  expect(memory.forgetMemory).toHaveBeenCalledWith(profile.userId, { all: true });
  vi.mocked(memory.forgetMemory).mockRejectedValue(new AppError('NOT_FOUND'));
  const response = await deleteItem(new Request('http://twiggy.test/api/chat/memory/other', { method: 'DELETE', headers: { authorization: 'Bearer test' } }), context);
  expect(response.status).toBe(404);
  expect(memory.forgetMemory).toHaveBeenLastCalledWith(profile.userId, { id: (await context.params).id });
});

it('logout closes before revoking and memory failures never block revocation', async () => {
  const order: string[] = [];
  vi.spyOn(db, 'update').mockReturnValue({ set: () => ({ where: async () => { order.push('revoke'); } }) } as unknown as ReturnType<typeof db.update>);
  vi.mocked(memory.closeSession).mockImplementation(async () => { order.push('close'); throw new Error('Memory unavailable'); });
  const response = await logout(new Request('http://twiggy.test/api/auth/logout', { method: 'POST', headers: { authorization: 'Bearer test' } }), context);
  expect(response.status).toBe(200); expect(order).toEqual(['close', 'revoke']);
  expect(response.headers.get('set-cookie')).toContain('Max-Age=0');
});

it('returns older chats last without exposing internal chat ids', async () => {
  const row = memory.emptyMemory(); const at = new Date().toISOString();
  row.last_chats = [{ id: 'internal-id', at, text: 'Wanted dosa' }];
  row.older_chats = { at, text: 'Often orders paneer' };
  vi.mocked(memory.readMemory).mockResolvedValue(row);
  const response = await GET(new Request('http://twiggy.test/api/chat/memory', { headers: { authorization: 'Bearer test' } }), context);
  expect(await response.json()).toEqual({ items: [], last_chats: [{ at, text: 'Wanted dosa' }, row.older_chats] });
});


describe.each([
  { path: '/api/chat', method: 'DELETE', handler: reset, status: 200 },
  { path: '/api/chat', method: 'POST', handler: chat, status: 200 },
  { path: '/api/chat/end', method: 'POST', handler: end, status: 202 },
  { path: '/api/auth/logout', method: 'POST', handler: logout, status: 200 },
])('$method $path memory scheduling', endpoint => {
  beforeEach(() => {
    vi.spyOn(conversation, 'resetConversation').mockResolvedValue(undefined);
    vi.spyOn(engine, 'runTurn').mockImplementation(async function* (_profile, _input, options) {
      options?.onMemoryPending?.();
      yield { type: 'done' };
    });
    vi.spyOn(db, 'update').mockReturnValue({ set: () => ({ where: async () => {} }) } as unknown as ReturnType<typeof db.update>);
  });

  it.each([false, true])('succeeds when after throws: %s', async throws => {
    if (throws) vi.mocked(after).mockImplementation(() => { throw new Error('Outside request scope'); });
    const response = await endpoint.handler(new Request(`http://twiggy.test${endpoint.path}`, {
      method: endpoint.method,
      headers: { authorization: 'Bearer test', 'x-forwarded-for': '192.0.2.1' },
      ...(endpoint.handler === chat ? { body: JSON.stringify({ text: 'hello', via: 'typed' }) } : {}),
    }), context);
    expect(response.status).toBe(endpoint.status);
    if (endpoint.handler === chat) {
      expect(await response.text()).toContain('data: {"type":"done"}');
    } else {
      expect(await response.json()).toEqual({ ok: true });
    }
    if (endpoint.handler === logout) {
      expect(db.update).toHaveBeenCalled();
      expect(response.headers.get('set-cookie')).toContain('Max-Age=0');
    }
    expect(after).toHaveBeenCalledExactlyOnceWith(expect.any(Function));
    expect(memory.summarisePending).not.toHaveBeenCalled();
    if (!throws) {
      const callback = vi.mocked(after).mock.calls[0][0];
      if (typeof callback !== 'function') throw new Error('Expected after callback');
      await callback();
      expect(memory.summarisePending).toHaveBeenCalledWith(profile.userId, { ip: '192.0.2.1' });
    }
  });
});
