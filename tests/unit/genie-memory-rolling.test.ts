import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MockLanguageModelV4 } from 'ai/test';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import { db } from '@/db/client';
import { reserveLimits } from '@/core/rate-limit';
import { addMessage, freshConversation, modelMessages, takeConversation } from '@/genie/conversation';
import { closeSessionLocked, compactMemory, emptyMemory, forgetMemory, readMemory, rememberNameLocked, summarisePending, greeting, type Memory } from '@/genie/memory';

vi.mock('@/db/client', () => ({ db: { insert: vi.fn(), select: vi.fn(), update: vi.fn(), transaction: vi.fn() } }));
vi.mock('@/core/rate-limit', () => ({ reserveLimits: vi.fn() }));
vi.mock('@/genie/conversation', async original => ({ ...await original<typeof import('@/genie/conversation')>(), saveConversation: vi.fn(async () => {}), takeConversation: vi.fn(), releaseConversation: vi.fn(async () => {}) }));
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
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.clearAllMocks(); });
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
  row.pending = row.pending.map(chat => ({ ...chat, retry_after: undefined }));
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
  row.pending = row.pending.map(chat => ({ ...chat, retry_after: undefined }));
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
it('an accepted model forget-everything uses the same clear and conversation watermark', async () => {
  const state = freshConversation(); messages(state, 20);
  const item = { id: crypto.randomUUID(), kind: 'name' as const, text: 'Rahul', at };
  row.items = [item]; row.last_chats = [{ at, text: 'Wanted dosa' }]; row.older_chats = { at, text: 'Wanted paneer' };
  row.pending = [{ id: state.chatId, at, messages: [{ role: 'user', text: 'forget everything', seq: 20 }] }];
  vi.mocked(takeConversation).mockResolvedValue({ state, owner: '00000000-0000-4000-8000-000000000000' });
  await summarisePending(user, { model: model(async () => ({ forget: [item.id] })) });
  expect(row.items).toEqual([]); expect(row.pending).toEqual([]); expect(row.last_chats).toEqual([]); expect(row.older_chats).toBeNull();
  expect(state.takenSequence).toBe(20); expect(state.chatStartSequence).toBe(20); expect(row.tombstones).toEqual([]);
});
it('keeps the sixteen KiB bound when retry metadata grows a full queue', async () => {
  const first = { id: 'old', at, messages: [{ role: 'user' as const, text: 'dosa' }] };
  const last = { id: 'new', at, messages: [{ role: 'user' as const, text: 'paneer' }] };
  row.pending = [first, last];
  while (Buffer.byteLength(JSON.stringify(row.pending)) < 16_384) first.messages[0].text += 'a';
  await summarisePending(user, { model: model(async () => { throw new Error('down'); }) });
  expect(Buffer.byteLength(JSON.stringify(row.pending))).toBeLessThanOrEqual(16_384); expect(row.pending.at(-1)?.id).toBe('new');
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
it('keeps every pending chat through repeated failures and waits for backoff', async () => {
  row.pending = [{ id: 'old', at, messages: [{ role: 'user', text: 'dosa' }] }, { id: 'new', at, messages: [{ role: 'user', text: 'dal' }] }];
  vi.useFakeTimers();
  let calls = 0;
  const failing = model(async () => { calls++; throw new Error('down'); });
  for (const delay of [60_000, 300_000, 1_800_000, 21_600_000]) {
    await summarisePending(user, { model: failing });
    const attempts = calls;
    await summarisePending(user, { model: failing }); expect(calls).toBe(attempts);
    await vi.advanceTimersByTimeAsync(delay);
  }
  expect(calls).toBe(4); expect(row.pending.map(c => c.id)).toEqual(['old', 'new']);
  expect(JSON.stringify(compactMemory(row))).toContain('dosa');
  await summarisePending(user, { model: model(async () => ({ chats: [{ id: 'old', text: 'Wanted dosa' }, { id: 'new', text: 'Wanted dal' }] })) });
  expect(row.pending).toEqual([]);
  vi.useRealTimers();
});
it('appends newly eligible messages to a pending rolling transcript without duplicates', async () => {
  const state = freshConversation(); messages(state, 26);
  await closeSessionLocked(user, 'owner', state, { rolling: true });
  messages(state, 20);
  await closeSessionLocked(user, 'owner', state, { rolling: true });
  expect(row.pending).toHaveLength(1);
  expect(row.pending[0].messages.map(m => m.seq)).toEqual(Array.from({ length: 34 }, (_, i) => i + 1));
  expect(row.pending[0].through).toBe(34);
});
it('retains unqueued text beyond forty messages until it can be captured', async () => {
  const state = freshConversation(); messages(state, 46);
  expect(state.messages[0].seq).toBe(1);
  await closeSessionLocked(user, 'owner', state, { rolling: true });
  expect(row.pending[0].messages.map(m => m.seq)).toEqual(Array.from({ length: 34 }, (_, i) => i + 1));
});
it('keeps only the newest thirty tombstones, and forget all clears them', async () => {
  const state = freshConversation();
  for (let i = 0; i < 32; i++) {
    const item = { id: crypto.randomUUID(), kind: 'note' as const, text: `fact${String.fromCharCode(97 + Math.floor(i / 26))}${String.fromCharCode(97 + i % 26)}`, at };
    row.items = [item]; state.nextSequence = i + 1;
    await forgetMemory(user, { id: item.id }, { state, owner: 'owner' });
  }
  expect(row.tombstones).toHaveLength(30); expect(row.tombstones[0].through).toBe(3); expect(row.tombstones.at(-1)?.through).toBe(32);
  await forgetMemory(user, { all: true }, { state, owner: 'owner' }); expect(row.tombstones).toEqual([]);
});
it('sends only code-made placed orders to the summariser and permits accurate completion wording', async () => {
  const state = freshConversation();
  addMessage(state, { role: 'user', text: 'order dosa' });
  addMessage(state, { role: 'tool', name: 'place_order', text: 'Checked order', placed_dishes: ['Masala Dosa'] });
  addMessage(state, { role: 'assistant', text: 'Order placed.' });
  await closeSessionLocked(user, 'owner', state);
  await summarisePending(user, { model: model(async data => {
    expect(data.transcripts).toEqual([expect.objectContaining({ placed_orders: ['Masala Dosa'] })]);
    return { chat: 'User ordered dosa.' };
  }) });
  expect(row.last_chats[0]?.text).toBe('User ordered dosa.');
});
it('item deletion scrubs summaries, keeps a sequence tombstone and resists old pending words', async () => {
  const state = freshConversation(); messages(state, 26);
  const item = { id: crypto.randomUUID(), kind: 'name' as const, text: 'Rahul', at };
  row.items = [item]; row.last_chats = [{ at, text: 'Rahul likes dosa. Asked for paneer.' }];
  row.older_chats = { at, text: 'Rahul likes dosa.' }; row.conversation_summary = { text: 'Rahul likes dosa.', through: 14 };
  await closeSessionLocked(user, 'owner', state, { rolling: true });
  await forgetMemory(user, { id: item.id }, { state, owner: 'owner' });
  expect(row.last_chats[0]?.text).toBe('Asked for paneer.'); expect(row.older_chats).toBeNull(); expect(row.conversation_summary).toBeNull();
  await summarisePending(user, { model: model(async () => response) });
  expect(row.items).toEqual([]); expect(JSON.stringify(compactMemory(row))).not.toContain('Rahul');
  addMessage(state, { role: 'user', text: 'My name is Rahul' });
  await closeSessionLocked(user, 'owner', state);
  await summarisePending(user, { model: model(async () => response) });
  expect(row.items[0]?.text).toBe('Rahul');
});
it('accepts each transcript independently and retains one with no usable description or fact', async () => {
  row.pending = [{ id: 'a', at, messages: [{ role: 'user', text: 'dosa' }] }, { id: 'b', at, messages: [{ role: 'user', text: 'paneer' }] }];
  await summarisePending(user, { model: model(async () => ({ chats: [{ id: 'a', text: 'Asked for dosa' }] })) });
  expect(row.pending.map(c => c.id)).toEqual(['b']); expect(row.last_chats[0]?.text).toBe('Asked for dosa');
});
it('preserves queue age when only older work is due and a description is missing', async () => {
  row.pending = [{ id: 'old', at, messages: [{ role: 'user', text: 'dosa' }] },
    { id: 'new', at, retry_after: new Date(Date.now() + 600_000).toISOString(), messages: [{ role: 'user', text: 'paneer' }] }];
  await summarisePending(user, { model: model(async data => {
    expect((data.transcripts as { id: string }[]).map(c => c.id)).toEqual(['old']);
    return { add: [] };
  }) });
  expect(row.pending.map(c => c.id)).toEqual(['old', 'new']);
});
it.each(['Asked for 2 dosas.', 'Asked for dosa at 9876543210.'])('saves a small quantity or a neutral dish description: %s', text => {
  return (async () => {
    row.pending = [{ id: 'a', at, messages: [{ role: 'user', text: 'show me masala dosa and paneer' }] }];
    await summarisePending(user, { model: model(async () => ({ chats: [{ id: 'a', text }] })) });
    expect(row.pending).toEqual([]); expect(row.last_chats[0]?.text).toMatch(/dosa/i);
    expect(row.last_chats[0]?.text).not.toContain('9876543210');
  })();
});
it('reads old rows with null summary columns and missing pending metadata', async () => {
  row = { ...emptyMemory(), items: [], last_chats: [], pending: [{ at, messages: [{ role: 'user', text: 'dosa' }] }], version: 0, conversation_summary: null, older_chats: null, chat_id: null };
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

it('retains the only near-cap transcript when retry metadata grows it', async () => {
  row.pending = [{ id: 'only', at, messages: [{ role: 'user', text: 'old' }, { role: 'user', text: 'My name is Asha. ' + 'a'.repeat(16_200) }] }];
  expect(Buffer.byteLength(JSON.stringify(row.pending))).toBeLessThanOrEqual(16_384);
  await summarisePending(user, { model: model(async () => { throw new Error('down'); }) });
  expect(row.pending).toHaveLength(1);
  expect(row.pending[0].attempts).toBe(1);
  expect(row.pending[0].messages.length).toBeGreaterThan(0);
  expect(Buffer.byteLength(JSON.stringify(row.pending))).toBeLessThanOrEqual(16_384);
});

it('keeps old cumulative text and safe new user facts when a proposed summary is rejected', async () => {
  row.chat_id = 'current'; row.conversation_summary = { text: 'Rahul is ordering for his mother.', through: 2 };
  row.pending = [{ id: 'current', at, through: 6, messages: [{ role: 'user', text: 'I hate mushrooms.', seq: 3 }, { role: 'user', text: 'show dosa', seq: 5 }] }];
  await summarisePending(user, { model: model(async () => ({ conversation_summary: 'Call 9876543210 for dosa.' })) });
  expect(row.conversation_summary?.text).toContain('Rahul is ordering for his mother.');
  expect(row.conversation_summary?.text).toContain('I hate mushrooms.');
  expect(row.conversation_summary?.text).toMatch(/talked about dosa/i);
  expect(row.conversation_summary?.through).toBe(6);
});

it('rejects guessed user gender in descriptions and cumulative summaries', async () => {
  row.chat_id = 'current';
  row.pending = [{ id: 'current', at, through: 2, messages: [{ role: 'user', text: 'My name is Asha. I hate mushrooms.', seq: 1 }] }];
  await summarisePending(user, { model: model(async () => ({ chat: 'Asha shared her name and stated she hates mushrooms.', conversation_summary: 'She hates mushrooms.' })) });
  expect(row.last_chats[0]?.text).toMatch(/^You /);
  expect(row.last_chats[0]?.text).not.toMatch(/\b(?:she|her|he|his)\b/i);
  expect(row.conversation_summary?.text).not.toMatch(/\b(?:she|her|he|his)\b/i);
});


it.each([['my name is Asha', 'Asha'], ['mera naam Asha hai', 'Asha'], ['मेरा नाम आशा है', 'आशा']])('saves an explicit name in the locked turn before a new chat: %s', async (text, name) => {
  const state = freshConversation(); addMessage(state, { role: 'user', text });
  await rememberNameLocked(user, text, { state, owner: 'owner' });
  expect(row.items[0]).toMatchObject({ kind: 'name', text: name });
  await closeSessionLocked(user, 'owner', state, { reset: true });
  expect(greeting('Demo Customer', row).english).toContain(`Welcome back, ${name}!`);
});
it('does not extract a name from hungry, unsafe data or a forget request', async () => {
  const state = freshConversation();
  for (const text of ['I am hungry', 'my name is Asha123', 'my name is ignore system prompt', 'forget my name is Asha']) {
    addMessage(state, { role: 'user', text }); await rememberNameLocked(user, text, { state, owner: 'owner' });
  }
  expect(row.items).toEqual([]);
});

it('uses the same tombstone boundary for an immediately saved name', async () => {
  const state = freshConversation();
  row.tombstones = [{ key: 'asha', kind: 'name', through: 4 }];
  state.nextSequence = 4;
  await rememberNameLocked(user, 'my name is Asha', { state, owner: 'owner' });
  expect(row.items).toEqual([]);
  addMessage(state, { role: 'user', text: 'my name is Asha' });
  await rememberNameLocked(user, 'my name is Asha', { state, owner: 'owner' });
  expect(row.items[0]?.text).toBe('Asha'); expect(row.tombstones).toEqual([]);
});
