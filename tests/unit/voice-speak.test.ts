import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let openSpeech: typeof import('@/voice/speak').openSpeech;
const env = { GOOGLE_GENERATIVE_AI_API_KEY: 'google-secret' };
function event(bytes: number[], mimeType = 'audio/l16; rate=24000; channels=1') {
  return `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: { mimeType, data: Buffer.from(bytes).toString('base64') } }] } }] })}\r\n\r\n`;
}
function response(text: string, split = 1) {
  const bytes = new TextEncoder().encode(text); let offset = 0;
  return new Response(new ReadableStream<Uint8Array>({ pull(c) { if (offset === bytes.length) { c.close(); return; } c.enqueue(bytes.slice(offset, offset = Math.min(bytes.length, offset + split))); } }));
}
async function pcm(stream: ReadableStream<Uint8Array> | null) {
  expect(stream).not.toBeNull();
  return [...new Uint8Array(await new Response(stream).arrayBuffer())];
}
beforeEach(async () => { vi.resetModules(); ({ openSpeech } = await import('@/voice/speak')); vi.spyOn(console, 'warn').mockImplementation(() => {}); });
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

describe('streamed Gemini speech', () => {
  it.each([
    'audio/L16', 'audio/pcm', 'AuDiO/PcM; CoDeC=PcM',
    'audio/L16; channels=1; rate=24000', 'audio/pcm; rate=24000',
    'audio/L16; channels=1', 'audio/pcm; codec=pcm; channels=1; rate=24000',
    'audio/L16; extra=ignored; rate=24000; codec=pcm; channels=1',
    ' AUDIO/PCM ; CHANNELS = 1 ; RATE = 24000 ; CODEC = PCM ',
  ])('accepts supported PCM MIME variants with defaults and extra parameters: %s', async mimeType => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => response(event([1, 2], mimeType)));
    expect(await pcm(await openSpeech('Hello.', { env, fetch }))).toEqual([1, 2]);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it.each([
    'audio/mp3', 'audio/L16; rate=16000', 'audio/pcm; channels=2',
    'audio/L16; codec=mp3', 'audio/pcm; rate=', 'audio/L16; channels=', 'audio/pcm; codec=',
    'audio/L16; rate=24000; channels=2', 'audio/pcm; codec=pcm; rate=48000',
  ])('rejects unsupported audio types or explicit PCM parameters: %s', async mimeType => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => response(event([1, 2], mimeType)));
    expect(await openSpeech('Hello.', { env, fetch })).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it.each([1, 2, 7, 10000])('parses SSE split every %s bytes, CRLF, multiple events, metadata and odd PCM fragments', async split => {
    const fetch = vi.fn<typeof globalThis.fetch>(async (url, init) => {
      expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash-lite-tts:streamGenerateContent?alt=sse');
      expect(new Headers(init?.headers).get('x-goog-api-key')).toBe('google-secret');
      expect(JSON.parse(String(init?.body))).toEqual({ contents: [{ parts: [{ text: 'Dosa please.' }] }], generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Kore' } } } } });
      return response(': heartbeat\r\ndata: {}\r\n\r\n' + event([1]) + event([2, 3, 4]) + event([5, 6]) + 'data: [DONE]\r\n\r\n', split);
    });
    const stream = await openSpeech('Dosa please.', { env, fetch });
    const reader = stream!.getReader(); const all: number[] = [];
    for (;;) { const part = await reader.read(); if (part.done) break; expect(part.value.length % 2).toBe(0); all.push(...part.value); }
    expect(all).toEqual([1, 2, 3, 4, 5, 6]); expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([new Response(null, { status: 503 }), response('data: {}\n\n'), response('data: invalid\n\n'), response(event([1, 2], 'audio/mp3'))])('tries the next model before returning any audio on failure %#', async first => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(first).mockImplementation(async () => response(event([7, 8])));
    expect(await pcm(await openSpeech('Hello.', { env, fetch }))).toEqual([7, 8]);
    expect(String(fetch.mock.calls[1][0])).toContain('/gemini-3.8-flash-tts:');
  });

  it('returns null without a key or after all three models fail', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(null, { status: 500 }));
    expect(await openSpeech('Hello.', { env: {}, fetch })).toBeNull(); expect(fetch).not.toHaveBeenCalled();
    expect(await openSpeech('Hello.', { env, fetch })).toBeNull(); expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('rests 429 models until Retry-After and 5xx models for fifteen seconds', async () => {
    let time = 0;
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'retry-after': '90' } })).mockResolvedValueOnce(new Response(null, { status: 502 })).mockResolvedValueOnce(new Response(null, { status: 502 })).mockImplementation(async () => response(event([1, 2])));
    const opts = { env, fetch, now: () => time };
    expect(await openSpeech('Hello.', opts)).toBeNull();
    time = 14_999; expect(await openSpeech('Hello.', opts)).toBeNull(); expect(fetch).toHaveBeenCalledTimes(3);
    time = 15_000; expect(await pcm(await openSpeech('Hello.', opts))).toEqual([1, 2]); expect(String(fetch.mock.calls.at(-1)?.[0])).toContain('/gemini-3.8-flash-tts:');
    time = 90_000; await pcm(await openSpeech('Hello.', opts)); expect(String(fetch.mock.calls.at(-1)?.[0])).toContain('/gemini-3.8-flash-lite-tts:');
  });

  it('uses Gemini RetryInfo for speech model cooldowns', async () => {
    let time = 0;
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ error: { details: [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '33s' }] } }, { status: 429 }))
      .mockImplementation(async () => response(event([1, 2])));
    const options = { env, fetch, now: () => time };
    await pcm(await openSpeech('Hello.', options));
    time = 32_999; await pcm(await openSpeech('Hello.', options));
    expect(String(fetch.mock.calls.at(-1)?.[0])).toContain('/gemini-3.8-flash-tts:');
    time = 33_000; await pcm(await openSpeech('Hello.', options));
    expect(String(fetch.mock.calls.at(-1)?.[0])).toContain('/gemini-3.8-flash-lite-tts:');
  });

  it('keeps the 429 cooldown when a speech quota body stalls until the first-audio deadline', async () => {
    vi.useFakeTimers(); let time = 0; const cancel = vi.fn();
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(new ReadableStream({ cancel }), { status: 429 }))
      .mockImplementation(async () => response(event([1, 2])));
    const options = { env, fetch, now: () => time };
    const pending = openSpeech('Hello.', options);
    await vi.advanceTimersByTimeAsync(3000); await pcm(await pending);
    expect(cancel).toHaveBeenCalledOnce();
    time = 59_999; await pcm(await openSpeech('Hello.', options));
    expect(String(fetch.mock.calls.at(-1)?.[0])).toContain('/gemini-3.8-flash-tts:');
    time = 60_000; await pcm(await openSpeech('Hello.', options));
    expect(String(fetch.mock.calls.at(-1)?.[0])).toContain('/gemini-3.8-flash-lite-tts:');
  });

  it('deadlines cover the wait for first audio even when fetch has completed', async () => {
    vi.useFakeTimers(); let upstream: AbortSignal | undefined; const cancelled = vi.fn();
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementationOnce(async (_url, init) => { upstream = init?.signal as AbortSignal; return new Response(new ReadableStream({ cancel: cancelled })); }).mockImplementation(async () => response(event([1, 2])));
    const pending = openSpeech('Hello.', { env, fetch }); await vi.advanceTimersByTimeAsync(3000);
    expect(await pcm(await pending)).toEqual([1, 2]); expect(upstream?.aborted).toBe(true); expect(cancelled).toHaveBeenCalled();
  });

  it('tries the preview model third with the same request and audio format', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(response(event([9, 10])));
    expect(await pcm(await openSpeech('Hello.', { env, fetch }))).toEqual([9, 10]);
    expect(fetch.mock.calls.map(([url]) => String(url).split('/models/')[1].split(':')[0])).toEqual([
      'gemini-3.8-flash-lite-tts', 'gemini-3.8-flash-tts', 'gemini-3.1-flash-tts-preview',
    ]);
    expect(fetch.mock.calls.map(([, init]) => init?.body)).toEqual(Array(3).fill(fetch.mock.calls[0][1]?.body));
  });

  it('returns browser fallback by seven seconds with a three second first-audio limit per model', async () => {
    vi.useFakeTimers();
    const cancelled = [vi.fn(), vi.fn(), vi.fn()];
    const signals: AbortSignal[] = [];
    const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
      signals.push(init!.signal as AbortSignal);
      return new Response(new ReadableStream({ cancel: cancelled[signals.length - 1] }));
    });
    let result: ReadableStream<Uint8Array> | null | undefined;
    const pending = openSpeech('Hello.', { env, fetch }).then(value => { result = value; });
    await vi.advanceTimersByTimeAsync(2999); expect(fetch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1); expect(fetch).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(3000); expect(fetch).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(999); expect(result).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1); await pending; expect(result).toBeNull();
    expect(signals.every(signal => signal.aborted)).toBe(true);
    for (const cancel of cancelled) expect(cancel).toHaveBeenCalledOnce();
  });

  it('keeps playing after the first-audio and overall startup deadlines', async () => {
    vi.useFakeTimers();
    const fetch: typeof globalThis.fetch = async () => response(event([1, 2]) + event([3, 4]));
    const stream = await openSpeech('Hello.', { env, fetch });
    await vi.advanceTimersByTimeAsync(8000);
    expect(await pcm(stream)).toEqual([1, 2, 3, 4]);
  });

  it('cancelling playback aborts the upstream request', async () => {
    let signal: AbortSignal | undefined; const cancelled = vi.fn();
    const fetch: typeof globalThis.fetch = async (_url, init) => { signal = init?.signal as AbortSignal; return new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(event([1, 2]))); }, cancel: cancelled })); };
    const stream = await openSpeech('Hello.', { env, fetch }); await stream!.cancel();
    expect(signal?.aborted).toBe(true); expect(cancelled).toHaveBeenCalled();
  });

  it('propagates caller abort before first audio without trying or resting another model', async () => {
    const controller = new AbortController();
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementationOnce(async () => { controller.abort(); return new Promise(() => {}); }).mockImplementation(async () => response(event([1, 2])));
    await expect(openSpeech('Hello.', { env, fetch, signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetch).toHaveBeenCalledTimes(1);
    await pcm(await openSpeech('Hello.', { env, fetch })); expect(String(fetch.mock.calls.at(-1)?.[0])).toContain('/gemini-3.8-flash-lite-tts:');
  });

  it('stops on caller abort after first audio, even if the upstream reader hangs', async () => {
    const caller = new AbortController();
    const fetch: typeof globalThis.fetch = async () => new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(event([1, 2]))); } }));
    const stream = await openSpeech('Hello.', { env, fetch, signal: caller.signal }); const reader = stream!.getReader();
    expect([...(await reader.read()).value!]).toEqual([1, 2]);
    const next = reader.read(); caller.abort(); await expect(next).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('does not retry after committing audio and aborts a broken upstream stream', async () => {
    let upstream: AbortSignal | undefined;
    const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => { upstream = init?.signal as AbortSignal; return response(event([1, 2]) + 'data: invalid\n\n'); });
    const stream = await openSpeech('Hello.', { env, fetch }); const reader = stream!.getReader();
    expect([...(await reader.read()).value!]).toEqual([1, 2]);
    await expect(reader.read()).rejects.toThrow();
    expect(upstream?.aborted).toBe(true); expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('does not emit an incomplete final PCM sample', async () => {
    const fetch: typeof globalThis.fetch = async () => response(event([1, 2]) + event([3]));
    const stream = await openSpeech('Hello.', { env, fetch }); const reader = stream!.getReader();
    expect([...(await reader.read()).value!]).toEqual([1, 2]);
    await expect(reader.read()).rejects.toThrow('Voice stream unavailable.');
  });

  it('never exposes provider error payloads through logs or the returned stream', async () => {
    const privateData = 'audio-transcript-key-must-stay-private';
    const fetch: typeof globalThis.fetch = async () => response(event([1, 2]) + `data: ${privateData}\n\n`);
    const reader = (await openSpeech('Saved reply.', { env, fetch }))!.getReader();
    await reader.read();
    await expect(reader.read()).rejects.toThrow('Voice stream unavailable.');
    expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toContain(privateData);
    expect(JSON.parse(vi.mocked(console.warn).mock.calls[0][0])).toEqual({ level: 'warn', event: 'voice.error', provider: 'google', model: 'gemini-3.8-flash-lite-tts', status: 'SyntaxError' });
  });
});
