import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as auth from '@/core/auth';
import * as carts from '@/core/cart';
import * as limits from '@/core/rate-limit';
import * as conversation from '@/genie/conversation';
import * as engine from '@/genie/engine';
import * as memory from '@/genie/memory';
vi.mock('next/server', () => ({ after: vi.fn() }));
import { POST, GET, DELETE } from '@/app/api/chat/route';
import { profile } from '../components/fixtures';

const methods = [{ method: 'POST', handler: POST }, { method: 'GET', handler: GET }, { method: 'DELETE', handler: DELETE }];
const context = { params: Promise.resolve({}) };

describe('POST /api/chat bill identity', () => {
  beforeEach(() => { vi.spyOn(auth, 'authenticate').mockResolvedValue({ profile, kind: 'eval' }); });
  it.each([{ text: 'yes' }, { action: 'confirm' }, { action: 'reject' }])('passes a bill alongside $text $action', async message => {
    const input = { ...message, via: 'typed', bill: 'bill-from-screen' };
    const response = await POST(new Request('http://twiggy.test/api/chat', { method: 'POST', headers: { authorization: 'Bearer test', 'content-type': 'application/json' }, body: JSON.stringify(input) }), context);
    expect(response.status).toBe(200); await response.text();
    expect(engine.runTurn).toHaveBeenCalledWith(profile, input, expect.any(Object));
  });
  it.each(['', 'x'.repeat(101), 123, null])('rejects an invalid bill code: %s', async bill => {
    const response = await POST(new Request('http://twiggy.test/api/chat', { method: 'POST', headers: { authorization: 'Bearer test', 'content-type': 'application/json' }, body: JSON.stringify({ text: 'yes', via: 'typed', bill }) }), context);
    expect(response.status).toBe(400); expect(engine.runTurn).not.toHaveBeenCalled();
  });
});

beforeEach(() => {
  vi.spyOn(memory, 'readMemory').mockResolvedValue(memory.emptyMemory());
  vi.spyOn(limits, 'hitLimit').mockResolvedValue(false);
  vi.spyOn(carts, 'viewCart').mockResolvedValue({ restaurant: null, items: [], total: 0, eta_minutes: 0, rules: { diets: [], allergens: [], max_total: null }, warnings: [] });
  vi.spyOn(conversation, 'readConversation').mockResolvedValue(conversation.freshConversation());
  vi.spyOn(conversation, 'resetConversation').mockResolvedValue(undefined);
  vi.spyOn(engine, 'runTurn').mockImplementation(async function* () { yield { type: 'done' }; });
});
afterEach(() => vi.restoreAllMocks());

describe.each(methods)('$method /api/chat token scope', ({ method, handler }) => {
  it.each(['session', 'eval', 'mcp', 'internal'])('accepts only session and eval credentials: %s', async kind => {
    vi.spyOn(auth, 'authenticate').mockResolvedValue({ profile, kind });
    const request = new Request('http://twiggy.test/api/chat', {
      method, headers: { authorization: 'Bearer test', 'content-type': 'application/json' },
      ...(method === 'POST' ? { body: JSON.stringify({ action: 'reject', via: 'typed' }) } : {}),
    });
    const response = await handler(request, context);
    const allowed = kind === 'session' || kind === 'eval';
    expect(response.status).toBe(allowed ? 200 : 403);
    if (!allowed) expect(await response.json()).toMatchObject({ error: { code: 'FORBIDDEN' } });
    else if (method === 'POST') expect(await response.text()).toContain('"type":"done"');
    else if (method === 'GET') expect(await response.json()).toMatchObject({ messages: [], cart: { items: [] } });
    else expect(await response.json()).toEqual({ ok: true });
  });
});
