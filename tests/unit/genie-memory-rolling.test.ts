import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MockLanguageModelV4 } from 'ai/test';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import { db } from '@/db/client';
import { reserveLimits } from '@/core/rate-limit';
import { addMessage, freshConversation, modelMessages } from '@/genie/conversation';
import { closeSessionLocked, compactMemory, emptyMemory, forgetMemory, readMemory, summarisePending, type Memory } from '@/genie/memory';

vi.mock('@/db/client', () => ({ db: { insert: vi.fn(), select: vi.fn(), update: vi.fn(), transaction: vi.fn() } }));
vi.mock('@/core/rate-limit', () => ({ reserveLimits: vi.fn() }));
vi.mock('@/genie/conversation', async original => ({ ...await original<typeof import('@/genie/conversation')>(), saveConversation: vi.fn(async () => {}) }));
let row: Memory;
const user = crypto.randomUUID();
const at = new Date().toISOString();
beforeEach(() => {
  row = emptyMemory();
  vi.mocked(db.transaction).mockImplementation(async work => work(db as unknown as Parameters<Parameters<typeof db.transaction>[0]>[0]));
  vi.mocked(db.insert).mockReturnValue({ values: () => ({ onConflictDoNothing: async () => {} }) } as unknown as ReturnType<typeof db.insert>);
  vi.mocked(db.select).mockReturnValue({ from: () => ({ where: () => { const value = Promise.resolve([structuredClone(row)]); return Object.assign(value, { for: () => value }); } }) } as unknown as ReturnType<typeof db.select>);
  vi.mocked(db.update).mockReturnValue({ set: (values: Partial<Memory>) => ({ where: async (condition: SQL) => {
    const params = new PgDialect().sqlToQuery(condition).params;
    if (params.length < 2 || params[1] === row.version) { const memoryValues = { ...values } as Partial<Memory> & { updated_at?: unknown }; delete memoryValues.updated_at; row = { ...row, ...structuredClone(memoryValues) }; }
  } }) } as unknown as ReturnType<typeof db.update>);
  vi.mocked(reserveLimits).mockResolvedValue({ keys: [], windowStart: new Date(), over: false });
});
afterEach(() => { vi.restoreAllMocks(); vi.clearAllMocks(); });
function model(work: (data: Record<string, unknown>) => Promise<unknown>) {
  return new MockLanguageModelV4({ doGenerate: async input => {
    const message = input.prompt.find(m => m.role === 'user');
    const text = message?.content.find(c => c.type === 'text');
    const data = JSON.parse(text?.type === 'text' ? text.text : '{}');
    return { content: [{ type: 'text', text: JSON.stringify(await work(data)) }], finishReason: { unified: 'stop', raw: undefined }, usage: { inputTokens: { total: 1, noCache: undefined, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 1, text: undefined, reasoning: undefined } }, warnings: [] };
  } });
}
const response = { add: [{ kind: 'name', text: 'Rahul', quote: 'My name is Rahul' }], chat: 'The user introduced Rahul and wanted dosa', conversation_summary: 'My name is Rahul. The user wanted dosa.' };
function messages(state: ReturnType<typeof freshConversation>, count: number) {
  for (let i = 0; i < count; i++) addMessage(state, { role: state.nextSequence % 2 ? 'assistant' : 'user', text: state.nextSequence ? 'Wanted dosa' : 'My name is Rahul' });
}
it('keeps message one in model data across sixty messages with one call per job', async () => {
  const state = freshConversation(); state.memory = row; messages(state, 26);
  await closeSessionLocked(user, 'owner', state);
  let calls = 0;
  const fake = model(async data => { calls++; expect(JSON.stringify(data)).toContain('Rahul'); return response; });
  await summarisePending(user, { model: fake }); state.memory = structuredClone(row);
  expect(row.conversation_summary?.through).toBe(14);
  messages(state, 20); await closeSessionLocked(user, 'owner', state);
  await summarisePending(user, { model: fake }); state.memory = structuredClone(row);
  messages(state, 14);
  expect(state.nextSequence).toBe(60); expect(state.messages).toHaveLength(40); expect(calls).toBe(2);
  expect(JSON.stringify({ history: modelMessages(state), ...compactMemory(row) })).toContain('Rahul');
  expect(modelMessages(state).some(m => m.content === 'My name is Rahul')).toBe(false);
  expect(row.last_chats).toHaveLength(1);
});
it('retains unsummarised context on failure and advances through only after success', async () => {
  const state = freshConversation(); messages(state, 26); await closeSessionLocked(user, 'owner', state);
  await summarisePending(user, { model: model(async () => { throw new Error('down'); }) });
  expect(row.conversation_summary).toBeNull(); expect(row.pending[0].attempts).toBe(1);
  expect(JSON.stringify(modelMessages(state))).toContain('My name is Rahul');
  await summarisePending(user, { model: model(async () => response) });
  expect(row.conversation_summary).toEqual({ text: response.conversation_summary, through: 14 }); expect(row.pending).toEqual([]);
});
it('resets summary even with no new messages, preserves seq and invalidates the old job', async () => {
  const state = freshConversation(); messages(state, 26); await closeSessionLocked(user, 'owner', state);
  let entered = false; let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
  const job = summarisePending(user, { model: model(async () => { entered = true; await gate; return response; }) });
  await vi.waitFor(() => expect(entered).toBe(true));
  const id = state.chatId; const version = row.version;
  await closeSessionLocked(user, 'owner', state, { reset: true }); release(); await job;
  expect(state.chatId).not.toBe(id); expect(state.messages).toEqual([]); expect(row.conversation_summary).toBeNull();
  expect(row.version).toBeGreaterThan(version); expect(state.nextSequence).toBe(26);
  addMessage(state, { role: 'user', text: 'new chat' }); expect(state.messages[0].seq).toBe(27);
  await summarisePending(user, { model: model(async () => response) });
  expect(row.conversation_summary).toBeNull();
});
it('forget all clears every summary and deletion wins during a call', async () => {
  const state = freshConversation(); messages(state, 26); await closeSessionLocked(user, 'owner', state);
  row.older_chats = { at, text: 'Wanted dal' };
  let entered = false; let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
  const job = summarisePending(user, { model: model(async () => { entered = true; await gate; return response; }) });
  await vi.waitFor(() => expect(entered).toBe(true));
  await forgetMemory(user, { all: true }, { state, owner: 'owner' }); release(); await job;
  expect(row.items).toEqual([]); expect(row.pending).toEqual([]); expect(row.last_chats).toEqual([]);
  expect(row.conversation_summary).toBeNull(); expect(row.older_chats).toBeNull();
  await closeSessionLocked(user, 'owner', state); expect(row.pending).toEqual([]);
});
it('panel close and reopen keep the same chat id; idle creates another', async () => {
  const state = freshConversation(); messages(state, 2); await closeSessionLocked(user, 'owner', state);
  await summarisePending(user, { model: model(async () => ({ chat: 'Wanted dosa' })) });
  const id = state.chatId;
  messages(state, 2); await closeSessionLocked(user, 'owner', state);
  await summarisePending(user, { model: model(async () => ({ chat: 'Chose dosa' })) });
  expect(row.last_chats).toHaveLength(1); expect(state.chatId).toBe(id);
  messages(state, 2); await closeSessionLocked(user, 'owner', state, { idle: true });
  expect(state.chatId).not.toBe(id); expect(state.messages).toHaveLength(6);
});
it('drops only the oldest pending chat after three failures and keeps newer work', async () => {
  row.pending = [{ id: 'old', at, messages: [{ role: 'user', text: 'dosa' }] }, { id: 'new', at, messages: [{ role: 'user', text: 'dal' }] }];
  for (let i = 0; i < 3; i++) await summarisePending(user, { model: model(async () => { throw new Error('down'); }) });
  expect(row.pending.map(c => c.id)).toEqual(['new']);
  await summarisePending(user, { model: model(async () => ({ chat: 'Wanted dal' })) }); expect(row.pending).toEqual([]);
});
it('reads old rows with null summary columns and missing pending metadata', async () => {
  row = { items: [], last_chats: [], pending: [{ at, messages: [{ role: 'user', text: 'dosa' }] }], version: 0, conversation_summary: null, older_chats: null, chat_id: null };
  expect((await readMemory(user)).conversation_summary).toBeNull();
  await summarisePending(user, { model: model(async () => ({ chat: 'Wanted dosa' })) });
  expect(row.last_chats[0]?.text).toBe('Wanted dosa');
});
it('reserves separate user and shared-network daily quotas', async () => {
  row.pending = [{ at, messages: [{ role: 'user', text: 'dosa' }] }];
  await summarisePending(user, { ip: '192.0.2.1', model: model(async () => ({ chat: 'Wanted dosa' })) });
  expect(reserveLimits).toHaveBeenCalledWith([`genie-memory:user:${user}`], 30, 86_400_000);
  expect(reserveLimits).toHaveBeenCalledWith([expect.stringMatching(/^genie-memory:ip:[a-f0-9]{64}$/)], 200, 86_400_000);
});

it('captures a bounded rolling prefix without losing early Hindi facts to the newest twelve', async () => {
  const state = freshConversation();
  addMessage(state, { role: 'user', text: 'मुझे पनीर पसंद है।' + ' खाना'.repeat(180) });
  for (let i = 1; i < 26; i++) addMessage(state, { role: i % 2 ? 'assistant' : 'user', text: `tail ${i} ` + 'खाना '.repeat(180) });
  await closeSessionLocked(user, 'owner', state, { rolling: true });
  expect(Buffer.byteLength(JSON.stringify(row.pending))).toBeLessThanOrEqual(16_384);
  expect(row.pending[0].messages[0].text).toContain('मुझे पनीर पसंद है');
  expect(row.pending[0].messages.every(m => m.seq! <= row.pending[0].through!)).toBe(true);
  expect(row.pending[0].through).toBeLessThanOrEqual(14);
  await summarisePending(user, { model: model(async data => {
    expect(JSON.stringify(data)).toContain('मुझे पनीर पसंद है');
    expect(JSON.stringify(data)).not.toContain('tail 25');
    return { conversation_summary: 'मुझे पनीर पसंद है।' };
  }) });
  expect(row.conversation_summary?.text).toBe('मुझे पनीर पसंद है।');
});
