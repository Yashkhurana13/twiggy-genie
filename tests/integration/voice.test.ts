import { createHash } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, like } from 'drizzle-orm';
import { authenticate, issueToken } from '@/core/auth';
import { createEvalUser } from '@/core/users';
import { db, pool } from '@/db/client';
import { migrateDb } from '@/db/migrate';
import { seed } from '@/db/seed';
import { conversations, usageCounters } from '@/db/schema';
import { freshConversation, readConversation, releaseConversation, saveConversation, takeConversation } from '@/genie/conversation';
import { GET as chat, DELETE as clearChat } from '@/app/api/chat/route';
import { POST as transcribe } from '@/app/api/voice/transcribe/route';
import { POST as speak } from '@/app/api/voice/speak/route';
import { resetDb } from '../helpers/db';

const origin = 'https://twiggy.test';
const context = { params: Promise.resolve({}) };
const day = 86_400_000;
function recording() { const bytes = new Uint8Array(100); bytes.set([0x1a, 0x45, 0xdf, 0xa3]); return bytes; }
function request(path: string, token: string, body?: BodyInit, headers: Record<string, string> = {}, method = 'POST') {
  return new Request(`${origin}/api/${path}`, { method, headers: { authorization: `Bearer ${token}`, 'x-forwarded-for': '192.0.2.10', ...headers }, body, ...(body instanceof ReadableStream ? { duplex: 'half' } : {}) });
}
async function caller(kind: 'session' | 'eval' | 'mcp' | 'internal' = 'eval') {
  const evalToken = await createEvalUser({ diet: 'veg', city: 'Bengaluru' });
  const user = (await authenticate(evalToken))!;
  const token = kind === 'eval' ? evalToken : await issueToken(user.profile.userId, kind, { ttlMs: 600_000 });
  return { token, profile: user.profile };
}
async function savedReply(userId: string, speech: string, language: 'english' | 'hinglish' | 'hindi' = 'english') {
  const { owner, state } = await takeConversation(userId);
  try { await saveConversation(userId, owner, { ...state, speech, language }); }
  finally { await releaseConversation(userId, owner); }
}
beforeAll(async () => { await migrateDb(); await seed(); });
beforeEach(async () => {
  await resetDb();
  vi.stubEnv('GROQ_API_KEY', 'test-groq-key');
  vi.stubEnv('GOOGLE_GENERATIVE_AI_API_KEY', 'test-google-key');
  // The only replaced boundary is the external voice service. Auth, quotas and storage are real.
  vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>(async (_url, init) => {
    if (init?.body instanceof FormData) return Response.json({ text: 'Masala dosa please', segments: [{ no_speech_prob: 0.1, avg_logprob: -0.2 }] });
    const chunk = { candidates: [{ content: { parts: [{ inlineData: { mimeType: 'audio/l16; rate=24000; channels=1', data: 'AQIDBA==' } }] } }] };
    return new Response(`data: ${JSON.stringify(chunk)}\r\n\r\n`);
  }));
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
afterAll(async () => { await pool.end(); });

describe('voice routes with real authentication and storage', () => {
  it.each(['session', 'eval'] as const)('transcribes raw audio and streams the saved reply for a %s caller', async kind => {
    const { token, profile } = await caller(kind);
    const res = await transcribe(request('voice/transcribe?language=en-IN', token, recording(), { 'content-type': 'audio/webm;codecs=opus' }), context);
    expect(res.status).toBe(200); expect(await res.json()).toEqual({ text: 'Masala dosa please', confident: true });
    await savedReply(profile.userId, 'One, Masala Dosa, 272 rupees.');
    const audio = await speak(request('voice/speak', token), context);
    expect(audio.status).toBe(200); expect(audio.headers.get('content-type')).toBe('audio/l16; rate=24000; channels=1');
    expect([...new Uint8Array(await audio.arrayBuffer())]).toEqual([1, 2, 3, 4]);
  });

  it.each(['mcp', 'internal'] as const)('rejects %s credentials on both routes', async kind => {
    const { token } = await caller(kind);
    expect((await transcribe(request('voice/transcribe', token, recording(), { 'content-type': 'audio/webm' }), context)).status).toBe(403);
    expect((await speak(request('voice/speak', token), context)).status).toBe(403);
    expect(await db.select().from(usageCounters).where(like(usageCounters.key, 'voice:%'))).toEqual([]);
  });

  it('never reads another caller’s speech, accepts injected text, or exposes speech through GET chat', async () => {
    const a = await caller(); const b = await caller();
    await savedReply(a.profile.userId, 'Only caller A.', 'hinglish');
    await savedReply(b.profile.userId, 'Only caller B.', 'hindi');
    vi.stubEnv('GOOGLE_GENERATIVE_AI_API_KEY', '');
    const response = await speak(request(`voice/speak?user_id=${b.profile.userId}&text=injected`, a.token), context);
    expect(await response.json()).toEqual({ text: 'Only caller A.', language: 'en-IN' });
    expect((await speak(request('voice/speak', a.token, JSON.stringify({ text: 'injected' })), context)).status).toBe(400);
    const visible = await chat(request('chat', a.token, undefined, {}, 'GET'), context);
    expect(visible.status).toBe(200); expect(JSON.stringify(await visible.json())).not.toContain('Only caller');
    expect((await readConversation(b.profile.userId)).speech).toBe('Only caller B.');
    expect((await clearChat(request('chat', a.token, undefined, {}, 'DELETE'), context)).status).toBe(200);
    expect((await readConversation(a.profile.userId)).speech).toBe('');
    expect((await speak(request('voice/speak', a.token), context)).status).toBe(204);
  });

  it('reads legacy conversations without speech as silent', async () => {
    const { token, profile } = await caller();
    await db.update(conversations).set({ known_facts: {} }).where(eq(conversations.user_id, profile.userId));
    const [legacy] = await db.select().from(conversations).where(eq(conversations.user_id, profile.userId));
    expect(legacy.known_facts).not.toHaveProperty('speech');
    expect((await readConversation(profile.userId)).speech).toBe('');
    expect((await speak(request('voice/speak', token), context)).status).toBe(204);
    expect(freshConversation().speech).toBe('');
  });

  it('does not count invalid audio and cancels an oversized streamed upload', async () => {
    const { token } = await caller();
    expect((await transcribe(request('voice/transcribe', token, new Uint8Array(100), { 'content-type': 'audio/ogg' }), context)).status).toBe(415);
    let reads = 0; const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({ pull(c) { reads++; c.enqueue(new Uint8Array(1024 * 1024)); }, cancel }, { highWaterMark: 0 });
    expect((await transcribe(request('voice/transcribe', token, body, { 'content-type': 'audio/webm' }), context)).status).toBe(413);
    expect(reads).toBe(1); expect(cancel).toHaveBeenCalled();
    expect(await db.select().from(usageCounters).where(like(usageCounters.key, 'voice:%'))).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('charges a long upload to the caller and IP daily allowances and blocks the next request', async () => {
    const { token, profile } = await caller();
    vi.spyOn(Date, 'now').mockReturnValue(Math.floor(Date.now() / day) * day + 1);
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ text: 'Yes.', duration: 1600, segments: [{ no_speech_prob: 0.1, avg_logprob: -0.2 }] })));
    const invoke = () => transcribe(request('voice/transcribe', token, recording(), { 'content-type': 'audio/webm' }), context);
    const tooLong = await invoke();
    expect(tooLong.status).toBe(400);
    expect(await tooLong.json()).toEqual({ error: { code: 'INVALID_INPUT', message: 'The recording is too long.', next_step: 'Keep each message under 20 seconds.' } });
    const keys = {
      [`voice:transcribe:user:${profile.userId}:day`]: 80,
      [`voice:transcribe:ip:${createHash('sha256').update('192.0.2.10').digest('hex')}:day`]: 80,
      [`voice:transcribe:user:${profile.userId}:minute`]: 1,
    };
    const counts = async () => Object.fromEntries((await db.select().from(usageCounters).where(like(usageCounters.key, 'voice:transcribe:%'))).map(row => [row.key, row.count]));
    expect(await counts()).toEqual(keys);
    const limited = await invoke(); expect(limited.status).toBe(429);
    expect(await limited.json()).toMatchObject({ error: { code: 'RATE_LIMITED' } });
    expect(await counts()).toEqual(keys); expect(fetch).toHaveBeenCalledOnce();
  });

  describe.each([{ name: 'transcribe', handler: transcribe }, { name: 'speak', handler: speak }])('$name quotas', ({ name, handler }) => {
    it('admits at most twelve simultaneous requests in a minute and leaves the other endpoint available', async () => {
      const a = await caller(); await savedReply(a.profile.userId, 'Saved reply.');
      vi.spyOn(Date, 'now').mockReturnValue(Math.floor(Date.now() / 60_000) * 60_000 + 1);
      const invoke = () => handler(request(`voice/${name}`, a.token, name === 'transcribe' ? recording() : undefined, name === 'transcribe' ? { 'content-type': 'audio/webm' } : {}), context);
      const responses = await Promise.all(Array.from({ length: 13 }, invoke));
      expect(responses.filter(r => r.status === 200)).toHaveLength(12);
      const rejected = responses.find(r => r.status === 429)!; expect(rejected).toBeDefined(); expect(rejected.headers.get('retry-after')).toBe('60');
      await Promise.all(responses.filter(r => r.status === 200).map(r => r.arrayBuffer()));
      const other = name === 'speak' ? await transcribe(request('voice/transcribe', a.token, recording(), { 'content-type': 'audio/webm' }), context) : await speak(request('voice/speak', a.token), context);
      expect(other.status).toBe(200); await other.arrayBuffer();
    });

    it.each(['user', 'ip'] as const)('enforces the daily %s limit with a window-based retry-after', async kind => {
      const a = await caller();
      const now = Math.floor(Date.now() / day) * day + 1;
      vi.spyOn(Date, 'now').mockReturnValue(now);
      const suffix = kind === 'user' ? a.profile.userId : createHash('sha256').update('192.0.2.10').digest('hex');
      const key = `voice:${name}:${kind}:${suffix}:day`;
      await db.insert(usageCounters).values({ key, window_start: new Date(now - 1), count: kind === 'user' ? 80 : 150 });
      const res = await handler(request(`voice/${name}`, a.token, name === 'transcribe' ? recording() : undefined, name === 'transcribe' ? { 'content-type': 'audio/webm' } : {}), context);
      expect(res.status).toBe(429); expect(res.headers.get('retry-after')).toBe('86400');
      expect(await res.json()).toMatchObject({ error: { code: 'RATE_LIMITED' } });
      const [counter] = await db.select().from(usageCounters).where(eq(usageCounters.key, key));
      expect(counter.count).toBe(kind === 'user' ? 80 : 150);
    });
  });
});
