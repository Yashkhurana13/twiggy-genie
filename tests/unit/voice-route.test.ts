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
function request(path: string, body?: BodyInit, extra: HeadersInit = {}, signal?: AbortSignal) {
  return new Request(`http://twiggy.test/api/voice/${path}`, { method: 'POST', headers: { ...headers, ...extra }, body, signal, ...(body instanceof ReadableStream ? { duplex: 'half' } : {}) });
}
beforeEach(() => {
  vi.spyOn(auth, 'authenticate').mockResolvedValue({ profile, kind: 'eval' });
  vi.spyOn(limits, 'hitLimit').mockResolvedValue(false);
  vi.spyOn(limits, 'reserveLimits').mockImplementation(async keys => ({ keys, windowStart: new Date(0), over: false }));
  vi.spyOn(limits, 'releaseLimits').mockResolvedValue(undefined);
  vi.spyOn(transcription, 'transcribe').mockResolvedValue('Dosa please');
  vi.spyOn(speech, 'openSpeech').mockResolvedValue(null);
  vi.spyOn(conversation, 'readConversation').mockResolvedValue({ ...conversation.freshConversation(), speech: 'Your dosa is ready.' });
});
afterEach(() => { vi.restoreAllMocks(); });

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
    ['audio/wav', [0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x41, 0x56, 0x45]],
  ])('accepts %s and matching container bytes', async (type, signature) => {
    const req = request('transcribe?language=hi-IN', recording(signature as number[]), { 'content-type': type as string });
    const res = await transcribe(req, context); expect(res.status).toBe(200); expect(await res.json()).toEqual({ text: 'Dosa please' });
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
    expect((await transcribe(request('transcribe', recording(), { 'content-type': 'audio/webm', 'content-length': '2097153' }), context)).status).toBe(413);
    expect((await transcribe(request('transcribe', recording(), { 'content-type': 'audio/webm', 'content-length': '9999999999999999999999999' }), context)).status).toBe(413);
    expect(limits.reserveLimits).not.toHaveBeenCalled();
  });
  it('stops reading a chunked body immediately after it crosses 2 MB', async () => {
    let reads = 0; const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({ pull(c) { reads++; if (reads <= 2) c.enqueue(recording(undefined, 1024 * 1024)); else if (reads === 3) c.enqueue(new Uint8Array(1)); else throw new Error('Body read past limit'); }, cancel }, { highWaterMark: 0 });
    const res = await transcribe(request('transcribe', body, { 'content-type': 'audio/webm' }), context);
    expect(res.status).toBe(413); expect(await res.json()).toMatchObject({ error: { code: 'PAYLOAD_TOO_LARGE' } }); expect(reads).toBe(3); expect(cancel).toHaveBeenCalled(); expect(limits.reserveLimits).not.toHaveBeenCalled();
  });
  it('accepts exactly 2 MB', async () => {
    expect((await transcribe(request('transcribe', recording(undefined, 2 * 1024 * 1024), { 'content-type': 'audio/webm' }), context)).status).toBe(200);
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
      caller.abort(); stopped = opts!.signal!.aborted; opts!.signal!.throwIfAborted(); return '';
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
