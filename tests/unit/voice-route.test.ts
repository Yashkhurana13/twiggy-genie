import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as auth from '@/core/auth';
import * as limits from '@/core/rate-limit';
import * as conversation from '@/genie/conversation';
import * as transcription from '@/voice/transcribe';
import * as speech from '@/voice/speak';
import { AppError } from '@/core/errors';
import { POST as transcribe } from '@/app/api/voice/transcribe/route';
import { POST as speak } from '@/app/api/voice/speak/route';
import { profile } from '../components/fixtures';

const context = { params: Promise.resolve({}) };
const headers = { authorization: 'Bearer test', 'x-forwarded-for': '192.0.2.1, 203.0.113.1' };
function recording(signature: number[] = [0x1a, 0x45, 0xdf, 0xa3], size = 100) { const body = new Uint8Array(size); body.set(signature); return body; }
function wav(seconds = 1, junk = false) {
  const bytes = new Uint8Array(44 + seconds * 16000 + (junk ? 10 : 0));
  const view = new DataView(bytes.buffer);
  const tag = (at: number, text: string) => bytes.set(new TextEncoder().encode(text), at);
  tag(0, 'RIFF'); view.setUint32(4, bytes.length - 8, true); tag(8, 'WAVE');
  let at = 12;
  if (junk) { tag(at, 'JUNK'); view.setUint32(at + 4, 1, true); at += 10; }
  tag(at, 'fmt '); view.setUint32(at + 4, 16, true); view.setUint16(at + 8, 1, true); view.setUint16(at + 10, 1, true);
  view.setUint32(at + 12, 8000, true); view.setUint32(at + 16, 16000, true); view.setUint16(at + 20, 2, true); view.setUint16(at + 22, 16, true);
  tag(at + 24, 'data'); view.setUint32(at + 28, seconds * 16000, true);
  return bytes;
}
function request(path: string, body?: BodyInit, extra: HeadersInit = {}, signal?: AbortSignal) {
  return new Request(`http://twiggy.test/api/voice/${path}`, { method: 'POST', headers: { ...headers, ...extra }, body, signal, ...(body instanceof ReadableStream ? { duplex: 'half' } : {}) });
}
beforeEach(() => {
  vi.spyOn(auth, 'authenticate').mockResolvedValue({ profile, kind: 'eval' });
  vi.spyOn(limits, 'hitLimit').mockResolvedValue(false);
  vi.spyOn(limits, 'reserveLimits').mockImplementation(async keys => ({ keys, windowStart: new Date(0), over: false }));
  vi.spyOn(limits, 'releaseLimits').mockResolvedValue(undefined);
  vi.spyOn(transcription, 'transcribe').mockResolvedValue({ text: 'Dosa please', confident: true });
  vi.spyOn(speech, 'openSpeech').mockResolvedValue(null);
  vi.spyOn(conversation, 'readConversation').mockResolvedValue({ ...conversation.freshConversation(), speech: 'Your dosa is ready.' });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe.each([{ name: 'transcribe', handler: transcribe }, { name: 'speak', handler: speak }])('$name voice endpoint', ({ name, handler }) => {
  const valid = () => request(name, name === 'transcribe' ? recording() : undefined, name === 'transcribe' ? { 'content-type': 'audio/webm' } : {});
  it.each(['session', 'eval', 'mcp', 'internal'])('accepts only session and eval tokens: %s', async kind => {
    vi.spyOn(auth, 'authenticate').mockResolvedValue({ profile, kind });
    const res = await handler(valid(), context); expect(res.status).toBe(['session', 'eval'].includes(kind) ? 200 : 403);
  });
  it('requires authentication', async () => {
    vi.spyOn(auth, 'authenticate').mockResolvedValue(null);
    const res = await handler(valid(), context); expect(res.status).toBe(401); expect(limits.reserveLimits).not.toHaveBeenCalled();
  });
  it('reserves separate daily user/IP and per-minute user quotas after valid input', async () => {
    const res = await handler(valid(), context); expect(res.status).toBe(200); expect(res.headers.get('cache-control')).toBe('no-store');
    expect(limits.reserveLimits).toHaveBeenCalledWith([`voice:${name}:user:${profile.userId}:day`], 80, 86_400_000);
    expect(limits.reserveLimits).toHaveBeenCalledWith([expect.stringMatching(new RegExp(`^voice:${name}:ip:[a-f0-9]{64}:day$`))], 150, 86_400_000);
    expect(limits.reserveLimits).toHaveBeenCalledWith([`voice:${name}:user:${profile.userId}:minute`], 12, 60_000);
  });
  it.each([0, 1, 2])('returns a useful Retry-After and refunds rejected reservations for limit %s', async failed => {
    vi.spyOn(Date, 'now').mockReturnValue(1);
    let index = 0; vi.spyOn(limits, 'reserveLimits').mockImplementation(async keys => ({ keys, windowStart: new Date(0), over: index++ === failed }));
    const res = await handler(valid(), context); expect(res.status).toBe(429);
    const retry = Number(res.headers.get('retry-after')); expect(retry).toBe(failed === 2 ? 60 : 86400);
    expect(await res.json()).toMatchObject({ error: { code: 'RATE_LIMITED' } });
    expect(limits.releaseLimits).toHaveBeenCalled(); expect(transcription.transcribe).not.toHaveBeenCalled(); expect(speech.openSpeech).not.toHaveBeenCalled();
  });
});

describe('transcription request validation', () => {
  it.each([
    ['audio/webm;codecs=opus', [0x1a, 0x45, 0xdf, 0xa3]],
    ['audio/mp4', [0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70]],
    ['audio/ogg; codecs=opus', [0x4f, 0x67, 0x67, 0x53]],
  ])('accepts %s and matching container bytes', async (type, signature) => {
    const req = request('transcribe?language=hi-IN', recording(signature as number[]), { 'content-type': type as string });
    const res = await transcribe(req, context); expect(res.status).toBe(200); expect(await res.json()).toEqual({ text: 'Dosa please', confident: true });
    expect(transcription.transcribe).toHaveBeenCalledWith(recording(signature as number[]), (type as string).split(';')[0], 'hi-IN', { signal: req.signal });
  });
  it.each(['audio/webm', 'audio/mp4', 'audio/ogg', 'audio/wav'])('rejects incorrect %s magic before counting a request', async type => {
    const res = await transcribe(request('transcribe', recording([1, 2, 3, 4]), { 'content-type': type }), context);
    expect(res.status).toBe(415); expect(await res.json()).toMatchObject({ error: { code: 'UNSUPPORTED_MEDIA_TYPE' } }); expect(limits.reserveLimits).not.toHaveBeenCalled();
  });
  it.each(['audio/mpeg', 'application/json', 'video/webm', ''])('rejects unsupported content type %s', async type => {
    expect((await transcribe(request('transcribe', recording(), { 'content-type': type }), context)).status).toBe(415);
    expect(limits.reserveLimits).not.toHaveBeenCalled();
  });
  it('rejects a short body, invalid language and a declared oversized body without counting', async () => {
    expect((await transcribe(request('transcribe', recording(undefined, 99), { 'content-type': 'audio/webm' }), context)).status).toBe(400);
    expect((await transcribe(request('transcribe?language=fr-FR', recording(), { 'content-type': 'audio/webm' }), context)).status).toBe(400);
    expect((await transcribe(request('transcribe', recording(), { 'content-type': 'audio/webm', 'content-length': '524289' }), context)).status).toBe(413);
    expect((await transcribe(request('transcribe', recording(), { 'content-type': 'audio/webm', 'content-length': '9999999999999999999999999' }), context)).status).toBe(413);
    expect(limits.reserveLimits).not.toHaveBeenCalled();
  });
  it('stops reading a chunked body immediately after it crosses 512 KB', async () => {
    let reads = 0; const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({ pull(c) { reads++; if (reads <= 2) c.enqueue(recording(undefined, 256 * 1024)); else if (reads === 3) c.enqueue(new Uint8Array(1)); else throw new Error('Body read past limit'); }, cancel }, { highWaterMark: 0 });
    const res = await transcribe(request('transcribe', body, { 'content-type': 'audio/webm' }), context);
    expect(res.status).toBe(413); expect(await res.json()).toMatchObject({ error: { code: 'PAYLOAD_TOO_LARGE' } }); expect(reads).toBe(3); expect(cancel).toHaveBeenCalled(); expect(limits.reserveLimits).not.toHaveBeenCalled();
  });
  it('accepts exactly 512 KB', async () => {
    expect((await transcribe(request('transcribe', recording(undefined, 512 * 1024), { 'content-type': 'audio/webm' }), context)).status).toBe(200);
  });
  it.each([false, true])('accepts real WAV audio with 25 seconds of samples (padded extra chunk: %s)', async junk => {
    const res = await transcribe(request('transcribe', wav(25, junk), { 'content-type': 'audio/wav' }), context);
    expect(res.status).toBe(200); expect(await res.json()).toEqual({ text: 'Dosa please', confident: true });
    expect(transcription.transcribe).toHaveBeenCalledOnce();
  });
  it('rejects the formerly accepted WAV magic-only fixture because it has no fmt chunk', async () => {
    const bytes = recording([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x41, 0x56, 0x45]);
    const res = await transcribe(request('transcribe?language=hi-IN', bytes, { 'content-type': 'audio/wav' }), context);
    expect(res.status).toBe(400); expect(await res.json()).toMatchObject({ error: { code: 'INVALID_INPUT' } });
    expect(transcription.transcribe).not.toHaveBeenCalled(); expect(limits.reserveLimits).not.toHaveBeenCalled();
  });
  it.each([false, true])('rejects WAV audio over 25 seconds before a provider (forged lengths: %s)', async forged => {
    const bytes = wav(26);
    if (forged) { const view = new DataView(bytes.buffer); view.setUint32(4, 100, true); view.setUint32(40, 56, true); }
    const res = await transcribe(request('transcribe', bytes, { 'content-type': 'audio/wav' }), context);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: { code: 'INVALID_INPUT', message: 'The recording is too long.', next_step: 'Keep each message under 20 seconds.' } });
    expect(transcription.transcribe).not.toHaveBeenCalled(); expect(limits.reserveLimits).not.toHaveBeenCalled();
  });
  it.each([
    ['missing fmt', 12, 0, 32], ['truncated fmt', 16, 0xffffffff, 32],
    ['unknown encoding', 20, 99, 16], ['zero channels', 22, 0, 16], ['zero sample rate', 24, 0, 32],
    ['inflated byte rate', 28, 160000, 32], ['zero byte rate', 28, 0, 32],
    ['wrong block alignment', 32, 1, 16], ['zero bit depth', 34, 0, 16],
  ] as const)('rejects a WAV with %s before a provider', async (_name, offset, value, bits) => {
    const bytes = wav(); const view = new DataView(bytes.buffer);
    if (bits === 16) view.setUint16(offset, value, true); else view.setUint32(offset, value, true);
    const res = await transcribe(request('transcribe', bytes, { 'content-type': 'audio/wav' }), context);
    expect(res.status).toBe(400); expect(await res.json()).toMatchObject({ error: { code: 'INVALID_INPUT' } });
    expect(transcription.transcribe).not.toHaveBeenCalled(); expect(limits.reserveLimits).not.toHaveBeenCalled();
  });
  it.each([[26, 2], [60, 3], [60.01, 4]])('charges %s seconds of compressed audio as %s messages against the same daily user/IP counters', async (duration, units) => {
    vi.mocked(transcription.transcribe).mockRestore();
    vi.stubEnv('GROQ_API_KEY', 'test'); vi.stubEnv('GOOGLE_GENERATIVE_AI_API_KEY', 'test');
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ text: 'Yes.', duration, segments: [{ no_speech_prob: 0.1, avg_logprob: -0.2 }] })));
    const res = await transcribe(request('transcribe', recording(), { 'content-type': 'audio/webm' }), context);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: { code: 'INVALID_INPUT', message: 'The recording is too long.', next_step: 'Keep each message under 20 seconds.' } });
    const calls = vi.mocked(limits.reserveLimits).mock.calls;
    expect(calls.filter(([keys]) => keys[0] === `voice:transcribe:user:${profile.userId}:day`)).toHaveLength(units);
    const ipKey = calls.find(([keys]) => keys[0].startsWith('voice:transcribe:ip:'))![0][0];
    expect(calls.filter(([keys]) => keys[0] === ipKey)).toHaveLength(units);
    expect(calls.filter(([keys]) => keys[0].endsWith(':minute'))).toHaveLength(1);
    expect(limits.releaseLimits).not.toHaveBeenCalled(); expect(fetch).toHaveBeenCalledOnce();
  });
  it('keeps charges when long audio exceeds daily limits and still returns INVALID_INPUT', async () => {
    vi.mocked(transcription.transcribe).mockRestore(); vi.stubEnv('GROQ_API_KEY', 'test');
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ text: 'Yes.', duration: 61 })));
    let count = 0; vi.mocked(limits.reserveLimits).mockImplementation(async keys => ({ keys, windowStart: new Date(), over: ++count > 3 }));
    const res = await transcribe(request('transcribe', recording(), { 'content-type': 'audio/webm' }), context);
    expect(res.status).toBe(400); expect(await res.json()).toMatchObject({ error: { code: 'INVALID_INPUT' } });
    expect(limits.releaseLimits).not.toHaveBeenCalled(); expect(fetch).toHaveBeenCalledOnce();
    expect(limits.reserveLimits).toHaveBeenCalledTimes(9);
  });
  it('maps exhausted providers to 503 with the normal error shape', async () => {
    vi.spyOn(transcription, 'transcribe').mockRejectedValue(new AppError('VOICE_UNAVAILABLE'));
    const res = await transcribe(request('transcribe', recording(), { 'content-type': 'audio/webm' }), context);
    expect(res.status).toBe(503); expect(await res.json()).toMatchObject({ error: { code: 'VOICE_UNAVAILABLE', next_step: expect.any(String) } });
  });
  it('passes the client disconnect signal to transcription', async () => {
    const caller = new AbortController(); let stopped = false;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(transcription, 'transcribe').mockImplementation(async (_audio, _mime, _language, opts) => {
      caller.abort(); stopped = opts!.signal!.aborted; opts!.signal!.throwIfAborted(); return { text: '', confident: false };
    });
    await transcribe(request('transcribe', recording(), { 'content-type': 'audio/webm' }, caller.signal), context); expect(stopped).toBe(true);
  });
});

describe('speech is restricted to the caller’s saved reply', () => {
  it('ignores another conversation id in the URL and speaks only the authenticated user’s reply', async () => {
    const req = request('speak?user_id=another-user&text=arbitrary');
    const res = await speak(req, context);
    expect(conversation.readConversation).toHaveBeenCalledExactlyOnceWith(profile.userId);
    expect(speech.openSpeech).toHaveBeenCalledExactlyOnceWith('Your dosa is ready.', { signal: req.signal });
    expect(await res.json()).toEqual({ text: 'Your dosa is ready.', language: 'en-IN' });
  });
  it.each(['hindi', 'hinglish', 'english'] as const)('uses the saved %s reply language for browser fallback', async language => {
    vi.spyOn(conversation, 'readConversation').mockResolvedValue({ ...conversation.freshConversation(), language, speech: 'Saved reply.' });
    expect(await (await speak(request('speak'), context)).json()).toEqual({ text: 'Saved reply.', language: language === 'hindi' ? 'hi-IN' : 'en-IN' });
  });
  it('returns 204 for a new or silent turn', async () => {
    vi.spyOn(conversation, 'readConversation').mockResolvedValue(conversation.freshConversation());
    expect((await speak(request('speak'), context)).status).toBe(204); expect(speech.openSpeech).not.toHaveBeenCalled();
  });
  it('rejects arbitrary body text, including a chunked body, before counting', async () => {
    for (const body of ['arbitrary text', new ReadableStream({ start(c) { c.enqueue(new Uint8Array([1])); c.close(); } })]) {
      expect((await speak(request('speak', body), context)).status).toBe(400);
    }
    expect(limits.reserveLimits).not.toHaveBeenCalled(); expect(speech.openSpeech).not.toHaveBeenCalled();
  });
  it('streams the exact PCM content type and propagates playback cancellation', async () => {
    const cancel = vi.fn();
    vi.spyOn(speech, 'openSpeech').mockResolvedValue(new ReadableStream({ start(c) { c.enqueue(new Uint8Array([1, 2])); }, cancel }));
    const res = await speak(request('speak'), context); expect(res.headers.get('content-type')).toBe('audio/l16; rate=24000; channels=1');
    await res.body!.cancel(); expect(cancel).toHaveBeenCalled();
  });
});
