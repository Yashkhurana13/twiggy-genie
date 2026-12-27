import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as auth from '@/core/auth';
import * as limits from '@/core/rate-limit';
import * as conversation from '@/genie/conversation';
import * as live from '@/voice/live';
import { AppError } from '@/core/errors';
import { POST as createToken } from '@/app/api/voice/live/route';
import { POST as reply } from '@/app/api/voice/reply/route';
import { profile } from '../components/fixtures';

const context = { params: Promise.resolve({}) };
const token = 'auth_tokens/private-live-token';
function request(path: string, body?: BodyInit, headers: Record<string, string> = { authorization: 'Bearer test' }) {
  return new Request(`https://twiggy.test/api/voice/${path}`, { method: 'POST', headers: { 'x-forwarded-for': '192.0.2.1, 203.0.113.1', ...headers }, body, ...(body instanceof ReadableStream ? { duplex: 'half' } : {}) });
}
beforeEach(() => {
  vi.spyOn(auth, 'authenticate').mockResolvedValue({ profile, kind: 'eval' });
  vi.spyOn(limits, 'hitLimit').mockResolvedValue(false);
  vi.spyOn(limits, 'reserveLimits').mockImplementation(async keys => ({ keys, windowStart: new Date(), over: false }));
  vi.spyOn(limits, 'releaseLimits').mockResolvedValue(undefined);
  vi.spyOn(live, 'createLiveToken').mockResolvedValue(token);
  vi.spyOn(conversation, 'readConversation').mockResolvedValue({ ...conversation.freshConversation(), speech: 'One dosa. 272 rupees.\nThank you!' });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Unexpected provider call'); }));
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe.each([{ name: 'live', handler: createToken }, { name: 'reply', handler: reply }])('$name route admission', ({ name, handler }) => {
  it.each(['session', 'eval', 'mcp', 'internal'])('accepts only session and eval credentials: %s', async kind => {
    vi.mocked(auth.authenticate).mockResolvedValue({ profile, kind });
    const response = await handler(request(name), context);
    expect(response.status).toBe(['session', 'eval'].includes(kind) ? 200 : 403);
    expect(response.headers.get('cache-control')).toBe('no-store');
    if (response.status === 403) { expect(limits.reserveLimits).not.toHaveBeenCalled(); expect(live.createLiveToken).not.toHaveBeenCalled(); expect(conversation.readConversation).not.toHaveBeenCalled(); }
  });
  it.each(['absent', 'invalid'])('requires sign-in for %s credentials', async credentials => {
    vi.mocked(auth.authenticate).mockResolvedValue(null);
    const response = await handler(request(name, undefined, credentials === 'absent' ? {} : { authorization: 'Bearer invalid' }), context);
    expect(response.status).toBe(401); expect(limits.reserveLimits).not.toHaveBeenCalled();
  });
  it.each(['https://evil.test', 'null', ''])('rejects cross-site cookie POSTs with origin %s', async origin => {
    const response = await handler(request(name, undefined, { cookie: 'twg_session=test', host: 'twiggy.test', ...(origin ? { origin } : {}) }), context);
    expect(response.status).toBe(403); expect(await response.json()).toMatchObject({ error: { code: 'INVALID_INPUT' } });
    expect(auth.authenticate).not.toHaveBeenCalled(); expect(limits.reserveLimits).not.toHaveBeenCalled();
  });
  it('accepts a same-site signed-in cookie POST', async () => {
    expect((await handler(request(name, undefined, { cookie: 'twg_session=test', host: 'twiggy.test', origin: 'https://twiggy.test' }), context)).status).toBe(200);
  });
  it.each(['text', 'chunked', 'declared'] as const)('refuses a %s body before reserving quota', async kind => {
    const body = kind === 'chunked' ? new ReadableStream({ start(c) { c.enqueue(new Uint8Array([1])); c.close(); } }) : kind === 'text' ? 'injected speech' : undefined;
    const response = await handler(request(name, body, { authorization: 'Bearer test', ...(kind === 'declared' ? { 'content-length': '1' } : {}) }), context);
    expect(response.status).toBe(400); expect(await response.json()).toMatchObject({ error: { code: 'INVALID_INPUT' } });
    expect(limits.reserveLimits).not.toHaveBeenCalled(); expect(live.createLiveToken).not.toHaveBeenCalled(); expect(conversation.readConversation).not.toHaveBeenCalled();
  });
});

describe('live token route', () => {
  it.each(['en-IN', 'hi-IN'] as const)('returns the exact browser contract for %s without logging the token', async language => {
    const req = request(`live?language=${language}`);
    const response = await createToken(req, context);
    expect(response.status).toBe(200); expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ token, model: 'models/gemini-4-live', url: 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1alpha.GenerativeService.BidiGenerateContentConstrained', expires_in: 600 });
    expect(live.createLiveToken).toHaveBeenCalledExactlyOnceWith(language, { signal: req.signal });
    expect(JSON.stringify([...vi.mocked(console.warn).mock.calls, ...vi.mocked(console.error).mock.calls])).not.toContain(token);
  });
  it('defaults to en-IN like transcription', async () => {
    await createToken(request('live'), context);
    expect(live.createLiveToken).toHaveBeenCalledWith('en-IN', expect.any(Object));
  });
  it.each(['?language=fr-FR', '?language=', '?model=other', '?language=en-IN&text=injected', '?language=en-IN&language=hi-IN'])('refuses invalid or ambiguous query %s before charging', async query => {
    const response = await createToken(request(`live${query}`), context);
    expect(response.status).toBe(400); expect(await response.json()).toMatchObject({ error: { code: 'INVALID_INPUT' } });
    expect(limits.reserveLimits).not.toHaveBeenCalled(); expect(live.createLiveToken).not.toHaveBeenCalled();
  });
  it('reserves 20/user/day, 60/IP/day and 4/user/minute with a hashed IP', async () => {
    await createToken(request('live'), context);
    expect(vi.mocked(limits.reserveLimits).mock.calls).toEqual([
      [[`voice:live:user:${profile.userId}:day`], 20, 86_400_000],
      [[`voice:live:ip:${createHash('sha256').update('192.0.2.1').digest('hex')}:day`], 60, 86_400_000],
      [[`voice:live:user:${profile.userId}:minute`], 4, 60_000],
    ]);
  });
  it.each([0, 1, 2])('refunds every reservation and returns Retry-After when quota %s is exceeded', async over => {
    vi.spyOn(Date, 'now').mockReturnValue(1);
    let index = 0;
    vi.mocked(limits.reserveLimits).mockImplementation(async keys => ({ keys, windowStart: new Date(0), over: index++ === over }));
    const response = await createToken(request('live'), context);
    expect(response.status).toBe(429); expect(response.headers.get('retry-after')).toBe(over === 2 ? '60' : '86400');
    expect(limits.releaseLimits).toHaveBeenCalledTimes(3); expect(live.createLiveToken).not.toHaveBeenCalled();
  });
  it('refunds earlier reservations when the reservation store fails', async () => {
    vi.mocked(limits.reserveLimits).mockResolvedValueOnce({ keys: ['reserved'], windowStart: new Date(0), over: false }).mockRejectedValueOnce(new Error('Database unavailable'));
    expect((await createToken(request('live'), context)).status).toBe(500);
    expect(limits.releaseLimits).toHaveBeenCalledExactlyOnceWith({ keys: ['reserved'], windowStart: new Date(0), over: false });
    expect(live.createLiveToken).not.toHaveBeenCalled();
  });
  it('maps exhausted providers to the existing 503 error contract', async () => {
    vi.mocked(live.createLiveToken).mockRejectedValue(new AppError('VOICE_UNAVAILABLE'));
    const response = await createToken(request('live'), context);
    expect(response.status).toBe(503); expect(await response.json()).toMatchObject({ error: { code: 'VOICE_UNAVAILABLE' } });
    expect(response.headers.get('cache-control')).toBe('no-store');
  });
});

describe('saved reply route', () => {
  it.each(['hindi', 'hinglish', 'english'] as const)('returns the complete saved %s speech without a provider call', async language => {
    const text = '  Saved reply.\nदूसरी पंक्ति!  ';
    vi.mocked(conversation.readConversation).mockResolvedValue({ ...conversation.freshConversation(), language, speech: text });
    const response = await reply(request('reply?user_id=another-user&text=injected'), context);
    expect(await response.json()).toEqual({ text, language: language === 'hindi' ? 'hi-IN' : 'en-IN' });
    expect(conversation.readConversation).toHaveBeenCalledExactlyOnceWith(profile.userId);
    expect(fetch).not.toHaveBeenCalled(); expect(live.createLiveToken).not.toHaveBeenCalled();
  });
  it('returns an empty string for a silent or new conversation', async () => {
    vi.mocked(conversation.readConversation).mockResolvedValue(conversation.freshConversation());
    const response = await reply(request('reply'), context);
    expect(response.status).toBe(200); expect(await response.json()).toEqual({ text: '', language: 'en-IN' });
  });
  it('reserves only 60 replies per user per minute', async () => {
    await reply(request('reply'), context);
    expect(limits.reserveLimits).toHaveBeenCalledExactlyOnceWith([`voice:reply:user:${profile.userId}:minute`], 60, 60_000);
  });
  it('refunds a refused reply request and does not read speech', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1);
    vi.mocked(limits.reserveLimits).mockImplementation(async keys => ({ keys, windowStart: new Date(0), over: true }));
    const response = await reply(request('reply'), context);
    expect(response.status).toBe(429); expect(response.headers.get('retry-after')).toBe('60');
    expect(limits.releaseLimits).toHaveBeenCalledOnce(); expect(conversation.readConversation).not.toHaveBeenCalled();
  });
});
