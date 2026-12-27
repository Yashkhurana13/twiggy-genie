import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { MockLanguageModelV4 } from 'ai/test';
import { db, pool } from '@/db/client';
import { migrateDb } from '@/db/migrate';
import { accessTokens, conversations, genieMemories, usageCounters, users } from '@/db/schema';
import { issueToken } from '@/core/auth';
import { addMessage, freshConversation, readConversation, releaseConversation, resetConversation, saveConversation, takeConversation } from '@/genie/conversation';
import { closeSession, forgetMemory, readMemory, summarisePending } from '@/genie/memory';
import { POST as endChat } from '@/app/api/chat/end/route';
import { POST as logout } from '@/app/api/auth/logout/route';
import { DELETE as deleteItem } from '@/app/api/chat/memory/[id]/route';
import { TurnTools } from '@/genie/local-tools';
import { CartOut } from '@/core/schemas';
import { authenticate } from '@/core/auth';
import { resetDb } from '../helpers/db';

vi.mock('next/server', () => ({ after: vi.fn() }));
beforeAll(migrateDb);
beforeEach(resetDb);
afterEach(() => vi.restoreAllMocks());
afterAll(async () => { await pool.end(); });
const context = { params: Promise.resolve({}) };
async function user(name = 'Eval user') {
  const [row] = await db.insert(users).values({ name, address_text: 'Home', city: 'Bengaluru', lat: 12.97, lng: 77.59, diet: 'nonveg' }).returning();
  return row.id;
}
async function chat(id: string, text = 'My name is Rahul and I hate mushrooms') {
  const { owner, state } = await takeConversation(id);
  try {
    addMessage(state, { role: 'user', text });
    addMessage(state, { role: 'assistant', text: 'I understand.' });
    await saveConversation(id, owner, state);
  } finally { await releaseConversation(id, owner); }
}
const summary = { add: [{ kind: 'name', text: 'Rahul', quote: 'My name is Rahul' }, { kind: 'dislike', text: 'mushrooms', quote: 'I hate mushrooms' }], forget: [], chat: '' };
function model(work: () => Promise<unknown> = async () => summary) {
  return new MockLanguageModelV4({ doGenerate: async () => ({ content: [{ type: 'text', text: JSON.stringify(await work()) }], finishReason: { unified: 'stop', raw: undefined }, usage: { inputTokens: { total: 1, noCache: undefined, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 1, text: undefined, reasoning: undefined } }, warnings: [] }) });
}
function request(path: string, token: string) {
  return new Request(`http://twiggy.test${path}`, { method: 'POST', headers: { authorization: `Bearer ${token}` } });
}
async function makeDue(id: string) {
  const memory = await readMemory(id);
  await db.update(genieMemories).set({ pending: memory.pending.map(chat => ({ ...chat, retry_after: undefined })) }).where(eq(genieMemories.user_id, id));
}

it('lazily creates private memory for every account and closes each message only once', async () => {
  const a = await user(); const b = await user('Demo customer');
  await chat(a); await closeSession(a); await closeSession(a);
  expect((await readMemory(a)).pending).toHaveLength(1);
  expect((await readConversation(a)).messages).toHaveLength(2);
  await summarisePending(a, { model: model() });
  expect((await readMemory(a)).items.map(i => i.text)).toEqual(['Rahul', 'mushrooms']);
  expect((await readMemory(b)).items).toEqual([]);
  expect((await readMemory(b)).pending).toEqual([]);
});

it('New chat atomically keeps the transcript, preserves sequences, and does not queue assistant-only work', async () => {
  const id = await user(); await chat(id); const first = await readConversation(id);
  await resetConversation(id);
  expect((await readConversation(id)).messages).toEqual([]);
  expect((await readMemory(id)).pending[0].messages).toHaveLength(2);
  await chat(id, 'I like dosa'); await closeSession(id);
  const state = await readConversation(id);
  expect(state.messages[0].seq).toBeGreaterThan(first.messages.at(-1)!.seq!);
  expect((await readMemory(id)).pending).toHaveLength(2);
  const lock = await takeConversation(id);
  addMessage(lock.state, { role: 'assistant', text: 'Goodbye' }); await saveConversation(id, lock.owner, lock.state); await releaseConversation(id, lock.owner);
  await closeSession(id); expect((await readMemory(id)).pending).toHaveLength(2);
});

it('retains pending on failure and retries it later', async () => {
  const id = await user(); await chat(id); await closeSession(id);
  await summarisePending(id, { model: model(async () => { throw new Error('Provider unavailable'); }) });
  expect((await readMemory(id)).pending).toHaveLength(1);
  await makeDue(id);
  await summarisePending(id, { model: model() });
  expect((await readMemory(id)).pending).toEqual([]);
  expect((await readMemory(id)).items).toHaveLength(2);
});

it('two parallel summaries cannot save twice and hold no conversation lock while the model runs', async () => {
  const id = await user(); await chat(id); await closeSession(id);
  let entered = 0; let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const fake = model(async () => { entered++; await gate; return summary; });
  const a = summarisePending(id, { model: fake }); const b = summarisePending(id, { model: fake });
  await vi.waitFor(() => expect(entered).toBe(2));
  const lock = await takeConversation(id); await releaseConversation(id, lock.owner);
  release(); await Promise.all([a, b]);
  const memory = await readMemory(id);
  expect(memory.items).toHaveLength(2); expect(memory.pending).toEqual([]);
  expect(memory.version).toBe(2);
});

it('deletion wins against a summary already running, including clearing pending and marking visible messages taken', async () => {
  const id = await user(); await chat(id); await closeSession(id);
  let release!: () => void; let started!: () => void;
  const entered = new Promise<void>(resolve => { started = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  const work = summarisePending(id, { model: model(async () => { started(); await gate; return summary; }) });
  await entered; await forgetMemory(id, { all: true }); release(); await work;
  await closeSession(id);
  const memory = await readMemory(id);
  expect(memory.items).toEqual([]); expect(memory.pending).toEqual([]); expect(memory.last_chats).toEqual([]);
  expect((await readConversation(id)).messages).toHaveLength(2);
});

it('item deletion is scoped to its owner and invalidates an in-flight summary', async () => {
  const a = await user(); const b = await user(); await chat(a); await closeSession(a); await summarisePending(a, { model: model() });
  const memory = await readMemory(a); const id = memory.items[0].id;
  await expect(forgetMemory(b, { id })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  await forgetMemory(a, { id });
  expect((await readMemory(a)).version).toBe(memory.version + 1);
  expect((await readMemory(a)).items.some(i => i.id === id)).toBe(false);
});

it('caps pending transcripts at sixteen KiB by dropping the oldest sessions', async () => {
  const id = await user();
  for (let i = 0; i < 20; i++) { await chat(id, `${i} ${'खाना '.repeat(90)}`); await resetConversation(id); }
  const memory = await readMemory(id);
  expect(Buffer.byteLength(JSON.stringify(memory.pending))).toBeLessThanOrEqual(16_384);
  expect(memory.pending.at(-1)?.messages[0].text).toMatch(/^19 /);
});

it('keeps the newest user words even when one Devanagari session exceeds the pending cap', async () => {
  const id = await user(); const lock = await takeConversation(id);
  for (let i = 0; i < 20; i++) {
    addMessage(lock.state, { role: 'user', text: `${i} ${'खाना '.repeat(90)}` });
    addMessage(lock.state, { role: 'assistant', text: 'ठीक है। '.repeat(100) });
  }
  await saveConversation(id, lock.owner, lock.state); await releaseConversation(id, lock.owner);
  await resetConversation(id);
  const memory = await readMemory(id);
  expect(Buffer.byteLength(JSON.stringify(memory.pending))).toBeLessThanOrEqual(16_384);
  expect(memory.pending).toHaveLength(1);
  expect(memory.pending[0].messages.some(m => m.role === 'user' && m.text.startsWith('19 '))).toBe(true);
});

it('limits due summaries to thirty attempts per user and two hundred per IP per day', async () => {
  const id = await user(); await chat(id); await closeSession(id);
  const call = vi.fn(async () => { throw new Error('retry'); });
  for (let i = 0; i < 32; i++) {
    await makeDue(id);
    await summarisePending(id, { model: model(call), ip: '192.0.2.1' });
  }
  expect(call).toHaveBeenCalledTimes(30);
  const key = `genie-memory:ip:${createHash('sha256').update('192.0.2.1').digest('hex')}`;
  await db.update(usageCounters).set({ count: 199 }).where(eq(usageCounters.key, key));
  const other = await user(); await chat(other); await closeSession(other);
  await summarisePending(other, { model: model(call), ip: '192.0.2.1' });
  expect(call).toHaveBeenCalledTimes(31);
  await makeDue(other); await summarisePending(other, { model: model(call), ip: '192.0.2.1' });
  expect(call).toHaveBeenCalledTimes(31);
  expect((await readMemory(id)).pending).toHaveLength(1); expect((await readMemory(other)).pending).toHaveLength(1);
  expect((await db.select().from(usageCounters)).length).toBeGreaterThan(0);
});

it.each(['api', 'tool', 'model'] as const)('an item forgotten via %s cannot return from old words and can be restated later', async source => {
  const id = await user(); await chat(id); await closeSession(id); await summarisePending(id, { model: model() });
  const memory = await readMemory(id); const item = memory.items.find(i => i.kind === 'dislike')!;
  await db.update(genieMemories).set({ last_chats: [{ at: new Date().toISOString(), text: 'Hates mushrooms. Asked for dosa.' }],
    older_chats: { at: new Date().toISOString(), text: 'Hates mushrooms.' }, conversation_summary: { text: 'Hates mushrooms.', through: 2 } }).where(eq(genieMemories.user_id, id));
  const token = await issueToken(id, 'session', { ttlMs: 60_000 });
  if (source === 'api') {
    const response = await deleteItem(new Request(`http://twiggy.test/api/chat/memory/${item.id}`, { method: 'DELETE', headers: { authorization: `Bearer ${token}` } }), { params: Promise.resolve({ id: item.id }) });
    expect(response.status).toBe(200);
  } else if (source === 'model') {
    await chat(id, 'forget mushrooms'); await closeSession(id);
    await summarisePending(id, { model: model(async () => ({ forget: [item.id], chat: 'Forgot mushrooms.' })) });
  } else {
    const lock = await takeConversation(id);
    try {
      const profile = (await authenticate(token))!.profile;
      const tools = new TurnTools({ profile, state: lock.state, owner: lock.owner, text: 'forget mushrooms', cart: CartOut.parse({ restaurant: null, items: [], total: 0, eta_minutes: 0, rules: { diets: [], allergens: [], max_total: null }, warnings: [] }),
        guard: async () => {}, emit: () => {}, mcp: { call: async () => { throw new Error('No commerce'); }, definitions: [], close: async () => {} } });
      await tools.modelTools([], new AbortController().signal).forget_memory.execute!({ id: item.id }, { toolCallId: 'forget', messages: [], context: {} });
      await saveConversation(id, lock.owner, lock.state);
    } finally { await releaseConversation(id, lock.owner); }
  }
  let next = await readMemory(id);
  expect(next.items.some(i => i.text === 'mushrooms')).toBe(false); expect(next.older_chats).toBeNull(); expect(next.conversation_summary).toBeNull();
  expect(next.last_chats.every(c => !/mushroom/i.test(c.text))).toBe(true); expect(next.tombstones).toHaveLength(1);
  // Requeue the old conversation without another user assertion.
  const lock = await takeConversation(id);
  try { lock.state.takenSequence = 0; await saveConversation(id, lock.owner, lock.state); }
  finally { await releaseConversation(id, lock.owner); }
  await closeSession(id); await makeDue(id); await summarisePending(id, { model: model() });
  expect((await readMemory(id)).items.some(i => i.text === 'mushrooms')).toBe(false);
  await chat(id, 'I hate mushrooms'); await closeSession(id); await makeDue(id); await summarisePending(id, { model: model() });
  next = await readMemory(id); expect(next.items.some(i => i.text === 'mushrooms')).toBe(true); expect(next.tombstones).toEqual([]);
});

it('keeps missing descriptions pending while accepting safe quantities and neutral dish descriptions per chat', async () => {
  const id = await user(); await readMemory(id);
  const at = new Date().toISOString();
  await db.update(genieMemories).set({ pending: [
    { id: 'quantity', at, messages: [{ role: 'user', text: 'show me 2 dosas' }] },
    { id: 'unsafe', at, messages: [{ role: 'user', text: 'masala dosa and paneer' }] },
    { id: 'missing', at, messages: [{ role: 'user', text: 'noodles' }] },
  ] }).where(eq(genieMemories.user_id, id));
  await summarisePending(id, { model: model(async () => ({ chats: [{ id: 'quantity', text: 'Asked for 2 dosas.' }, { id: 'unsafe', text: 'Asked for dosa at 9876543210.' }] })) });
  const memory = await readMemory(id);
  expect(memory.pending.map(c => c.id)).toEqual(['missing']);
  expect(memory.last_chats.find(c => c.id === 'quantity')?.text).toBe('Asked for 2 dosas.');
  expect(memory.last_chats.find(c => c.id === 'unsafe')?.text).toMatch(/Talked about.*dosa/i);
});

it('end receives busy 409 and logout saves before revocation', async () => {
  const id = await user(); const token = await issueToken(id, 'session', { ttlMs: 60_000 }); await chat(id);
  const lock = await takeConversation(id);
  const busy = await endChat(request('/api/chat/end', token), context);
  expect(busy.status).toBe(409); expect(await busy.json()).toMatchObject({ error: { code: 'INVALID_INPUT' } });
  await releaseConversation(id, lock.owner);
  expect((await endChat(request('/api/chat/end', token), context)).status).toBe(202);
  expect((await logout(request('/api/auth/logout', token), context)).status).toBe(200);
  expect((await readMemory(id)).pending).toHaveLength(1);
  expect((await db.select().from(accessTokens).where(eq(accessTokens.user_id, id)))[0].revoked_at).not.toBeNull();
});

it('old rows without sequence fields still load, close and save', async () => {
  const id = await user();
  await db.insert(conversations).values({ user_id: id, messages: [{ role: 'user', text: 'My name is Rahul' }], known_facts: {} });
  const state = await readConversation(id); expect(state.messages[0].seq).toBe(1);
  await closeSession(id); expect((await readMemory(id)).pending).toHaveLength(1);
  await db.delete(users).where(eq(users.id, id));
  expect(await db.select().from(genieMemories).where(eq(genieMemories.user_id, id))).toEqual([]);
});

it('an expired owner cannot enqueue a transcript or overwrite a newer conversation', async () => {
  const id = await user(); const lock = await takeConversation(id);
  addMessage(lock.state, { role: 'user', text: 'Rahul' });
  await db.update(conversations).set({ lock_expires_at: sql`clock_timestamp() - interval '1 second'` }).where(and(eq(conversations.user_id, id), eq(conversations.lock_owner, lock.owner)));
  const { closeSessionLocked } = await import('@/genie/memory');
  await expect(closeSessionLocked(id, lock.owner, lock.state)).rejects.toThrow();
  expect((await readMemory(id)).pending).toEqual([]);
  expect(freshConversation().messages).toEqual([]);
});

it('persists rolling summaries separately from known_facts across later turns', async () => {
  const id = await user();
  const { closeSessionLocked } = await import('@/genie/memory');
  const lock = await takeConversation(id);
  for (let i = 0; i < 26; i++) addMessage(lock.state, { role: i % 2 ? 'assistant' : 'user', text: i ? 'Wanted dosa' : 'My name is Rahul' });
  await closeSessionLocked(id, lock.owner, lock.state, { rolling: true });
  await releaseConversation(id, lock.owner);
  await summarisePending(id, { model: model(async () => ({ chat: 'Rahul wanted dosa', conversation_summary: 'My name is Rahul. Wanted dosa.' })) });
  expect((await readMemory(id)).conversation_summary).toEqual({ text: 'My name is Rahul. Wanted dosa.', through: 14 });
  await chat(id, 'Show me paneer');
  expect((await readMemory(id)).conversation_summary?.through).toBe(14);
  const [row] = await db.select().from(conversations).where(eq(conversations.user_id, id));
  expect(row.known_facts).not.toHaveProperty('conversation_summary');
});

it('a reset with no new user messages invalidates an in-flight rolling job', async () => {
  const id = await user();
  const { closeSessionLocked } = await import('@/genie/memory');
  const lock = await takeConversation(id);
  for (let i = 0; i < 26; i++) addMessage(lock.state, { role: i % 2 ? 'assistant' : 'user', text: 'Wanted dosa' });
  await closeSessionLocked(id, lock.owner, lock.state);
  await releaseConversation(id, lock.owner);
  let entered = false; let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const job = summarisePending(id, { model: model(async () => { entered = true; await gate; return { chat: 'Wanted dosa', conversation_summary: 'Wanted dosa' }; }) });
  await vi.waitFor(() => expect(entered).toBe(true));
  await resetConversation(id); release(); await job;
  expect((await readMemory(id)).conversation_summary).toBeNull();
  const next = await readConversation(id);
  expect(next.chatId).not.toBe(lock.state.chatId); expect(next.nextSequence).toBe(26);
  await summarisePending(id, { model: model(async () => ({ chat: 'Wanted dosa', conversation_summary: 'Wanted dosa' })) });
  expect((await readMemory(id)).conversation_summary).toBeNull();
});

it('updates one entry per chat, folds the fourth and clears both summaries on forget all', async () => {
  const id = await user();
  await chat(id, 'I like dosa'); await closeSession(id);
  await summarisePending(id, { model: model(async () => ({ chat: 'Wanted dosa' })) });
  await chat(id, 'I like paneer'); await closeSession(id);
  await summarisePending(id, { model: model(async () => ({ chat: 'Wanted dosa and paneer' })) });
  expect((await readMemory(id)).last_chats).toHaveLength(1);
  for (let i = 0; i < 3; i++) {
    await resetConversation(id); await chat(id, 'I like dosa'); await closeSession(id);
    await summarisePending(id, { model: model(async () => ({ chat: 'Wanted dosa', older_chats: 'Often chooses dosa and paneer' })) });
  }
  const memory = await readMemory(id);
  expect(memory.last_chats).toHaveLength(3); expect(memory.older_chats?.text).toBe('Often chooses dosa and paneer');
  await forgetMemory(id, { all: true });
  const forgotten = await readMemory(id);
  expect(forgotten.last_chats).toEqual([]); expect(forgotten.older_chats).toBeNull(); expect(forgotten.conversation_summary).toBeNull();
});
