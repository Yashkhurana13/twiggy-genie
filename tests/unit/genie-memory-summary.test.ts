import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MockLanguageModelV4 } from 'ai/test';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import { db } from '@/db/client';
import { reserveLimits } from '@/core/rate-limit';
import { emptyMemory, summarisePending, type Memory } from '@/genie/memory';

vi.mock('@/db/client', () => ({ db: { insert: vi.fn(), select: vi.fn(), update: vi.fn() } }));
vi.mock('@/core/rate-limit', () => ({ reserveLimits: vi.fn() }));
const userId = crypto.randomUUID();
const proposal = { add: [{ kind: 'name', text: 'Rahul', quote: 'My name is Rahul' }], forget: [], chat: '' };
let row: Memory;
let writes: number;
const at = new Date().toISOString();
beforeEach(() => {
  row = { ...emptyMemory(), version: 3, pending: [{ at, messages: [{ role: 'user', text: 'My name is Rahul' }] }] }; writes = 0;
  vi.mocked(db.insert).mockReturnValue({ values: () => ({ onConflictDoNothing: async () => {} }) } as unknown as ReturnType<typeof db.insert>);
  vi.mocked(db.select).mockReturnValue({ from: () => ({ where: async () => [structuredClone(row)] }) } as unknown as ReturnType<typeof db.select>);
  vi.mocked(db.update).mockImplementation(() => ({ set: (values: Partial<Memory>) => ({ where: async (condition: SQL) => {
    const query = new PgDialect().sqlToQuery(condition);
    expect(query.params[0]).toBe(userId);
    if (query.params[1] === row.version) { writes++; const memoryValues = { ...values } as Partial<Memory> & { updated_at?: unknown }; delete memoryValues.updated_at; row = { ...row, ...memoryValues }; }
  } }) }) as unknown as ReturnType<typeof db.update>);
  vi.mocked(reserveLimits).mockResolvedValue({ keys: [], windowStart: new Date(), over: false });
});
afterEach(() => { vi.restoreAllMocks(); vi.clearAllMocks(); });
function model(work: () => Promise<string> = async () => JSON.stringify(proposal)) {
  return new MockLanguageModelV4({ doGenerate: async () => ({ content: [{ type: 'text', text: await work() }], finishReason: { unified: 'stop', raw: undefined }, usage: { inputTokens: { total: 1, noCache: undefined, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 1, text: undefined, reasoning: undefined } }, warnings: [] }) });
}
it('keeps pending on provider or invalid-JSON failure and can retry', async () => {
  await summarisePending(userId, { model: model(async () => { throw new Error('PRIVATE-MEMORY-TEXT'); }) });
  expect(row.pending).toHaveLength(1); expect(writes).toBe(1); expect(row.pending[0].attempts).toBe(1);
  row.pending = row.pending.map(chat => ({ ...chat, retry_after: undefined }));
  await summarisePending(userId, { model: model(async () => 'not JSON') });
  expect(row.pending).toHaveLength(1);
  row.pending = row.pending.map(chat => ({ ...chat, retry_after: undefined }));
  await summarisePending(userId, { model: model() });
  expect(row.items[0].text).toBe('Rahul'); expect(row.pending).toEqual([]); expect(row.version).toBe(6);
});
it('only one parallel summary can write a given version', async () => {
  let entered = 0; let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const fake = model(async () => { entered++; await gate; return JSON.stringify(proposal); });
  const a = summarisePending(userId, { model: fake }); const b = summarisePending(userId, { model: fake });
  await vi.waitFor(() => expect(entered).toBe(2)); release(); await Promise.all([a, b]);
  expect(writes).toBe(1); expect(row.items).toHaveLength(1);
});
it('a changed version wins over a model result, including user deletion', async () => {
  let entered = false; let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const job = summarisePending(userId, { model: model(async () => { entered = true; await gate; return JSON.stringify(proposal); }) });
  await vi.waitFor(() => expect(entered).toBe(true));
  row = { ...emptyMemory(), version: row.version + 1 }; release(); await job;
  expect(row.items).toEqual([]); expect(row.pending).toEqual([]); expect(writes).toBe(0);
});
it('counts user and hashed IP attempts through the existing limiter and never calls an over-limit model', async () => {
  vi.mocked(reserveLimits).mockResolvedValue({ keys: [], windowStart: new Date(), over: true });
  const work = vi.fn(async () => JSON.stringify(proposal));
  await summarisePending(userId, { model: model(work), ip: '192.0.2.1' });
  expect(reserveLimits).toHaveBeenCalledWith([`genie-memory:user:${userId}`], 30, 86_400_000);
  expect(reserveLimits).toHaveBeenCalledWith([expect.stringMatching(/^genie-memory:ip:[a-f0-9]{64}$/)], 200, 86_400_000);
  expect(work).not.toHaveBeenCalled(); expect(row.pending).toHaveLength(1);
});
it('stops after twenty seconds even if a provider ignores its abort signal', async () => {
  const controller = new AbortController();
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal);
  let entered = false;
  const job = summarisePending(userId, { model: model(async () => { entered = true; return new Promise<string>(() => {}); }) });
  await vi.waitFor(() => expect(entered).toBe(true));
  expect(timeout).toHaveBeenCalledWith(20_000); controller.abort();
  expect(await Promise.race([job.then(() => true), new Promise<boolean>(resolve => setTimeout(() => resolve(false), 100))])).toBe(true);
  expect(row.pending).toHaveLength(1); expect(row.pending[0].attempts).toBe(1);
});
it('does not log transcripts or provider error text', async () => {
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
  await summarisePending(userId, { model: model(async () => { throw new Error('Rahul PRIVATE-MEMORY-TEXT'); }) });
  expect(JSON.stringify(warning.mock.calls)).not.toMatch(/Rahul|PRIVATE-MEMORY-TEXT/);
});
