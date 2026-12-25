import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let providers: typeof import('@/voice/providers');
const quota = (delay = '33s', quotaId = 'GenerateRequestsPerMinutePerProjectPerModel-FreeTier') => ({
  error: { message: 'private provider body', details: [
    { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: delay },
    { '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaId }] },
  ] },
});
beforeEach(async () => {
  vi.resetModules(); providers = await import('@/voice/providers');
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });
async function rest(response: Response) {
  const request = providers.attempt(undefined, 3000);
  try { await providers.checkResponse(response, request); }
  catch (error) { providers.failed('google', 'gemini-3.8-flash-lite-tts', error, () => 0); }
  finally { request.close(); }
}
describe('Gemini quota responses', () => {
  it.each([
    ['33s', 'GenerateRequestsPerMinutePerProjectPerModel-FreeTier', 33_000],
    ['0.5s', 'GenerateRequestsPerMinutePerProjectPerModel-FreeTier', 500],
    ['33s', 'GenerateRequestsPerDayPerProjectPerModel-FreeTier', 3_600_000],
  ])('rests for %s / %s without logging the body', async (delay, quotaId, duration) => {
    await rest(Response.json(quota(delay, quotaId), { status: 429 }));
    expect(providers.available('gemini-3.8-flash-lite-tts', () => duration - 1)).toBe(false);
    expect(providers.available('gemini-3.8-flash-lite-tts', () => duration)).toBe(true);
    expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toContain('private');
    expect(JSON.parse(vi.mocked(console.warn).mock.calls[0][0])).toMatchObject({ event: 'voice.error', status: 429 });
  });
  it.each(['invalid JSON', JSON.stringify(quota('invalid')), JSON.stringify({ error: { details: {} } })])('keeps the existing default on an unusable body: %s', async body => {
    await rest(new Response(body, { status: 429 }));
    expect(providers.available('gemini-3.8-flash-lite-tts', () => 59_999)).toBe(false);
    expect(providers.available('gemini-3.8-flash-lite-tts', () => 60_000)).toBe(true);
  });
  it('cancels the body at 16 KB without reading the next chunk', async () => {
    let reads = 0; const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      pull(controller) { reads++; controller.enqueue(new Uint8Array(16 * 1024)); }, cancel,
    }, { highWaterMark: 0 });
    await rest(new Response(body, { status: 429 }));
    expect(reads).toBe(1); expect(cancel).toHaveBeenCalledOnce();
    expect(providers.available('gemini-3.8-flash-lite-tts', () => 59_999)).toBe(false);
  });
  it('bounds a stalled body by the attempt deadline and keeps the 429 default', async () => {
    vi.useFakeTimers(); const cancel = vi.fn();
    const pending = rest(new Response(new ReadableStream({ cancel }), { status: 429 }));
    await vi.advanceTimersByTimeAsync(3000); await pending;
    expect(cancel).toHaveBeenCalledOnce();
    expect(providers.available('gemini-3.8-flash-lite-tts', () => 59_999)).toBe(false);
    expect(providers.available('gemini-3.8-flash-lite-tts', () => 60_000)).toBe(true);
  });
  it('retains Retry-After when the body cannot be parsed', async () => {
    await rest(new Response('invalid', { status: 429, headers: { 'retry-after': '90' } }));
    expect(providers.available('gemini-3.8-flash-lite-tts', () => 89_999)).toBe(false);
    expect(providers.available('gemini-3.8-flash-lite-tts', () => 90_000)).toBe(true);
  });
});
