import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let transcribe: typeof import('@/voice/transcribe').transcribe;
const audio = new Uint8Array(100);
const env = { GROQ_API_KEY: 'groq-secret', GOOGLE_GENERATIVE_AI_API_KEY: 'google-secret' };
const prompt = 'Bhai, kuch spicy dikhao under 300 rupaye. Schezwan fried rice, paneer, biryani, dosa, Jain, peanut allergy.';
const spoken = (text = 'Paneer please', segment = { no_speech_prob: 0.1, avg_logprob: -0.2 }) => Response.json({ text, segments: [segment] });

beforeEach(async () => {
  vi.resetModules();
  ({ transcribe } = await import('@/voice/transcribe'));
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

describe('voice transcription', () => {
  it('sends the exact Roman Hinglish hint, verbose JSON and temperature zero to v3 first', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async (url, init) => {
      expect(url).toBe('https://api.groq.com/openai/v1/audio/transcriptions');
      expect(init?.method).toBe('POST');
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer groq-secret');
      const form = init?.body as FormData;
      expect(Object.fromEntries(form)).toMatchObject({ model: 'whisper-large-v3', language: 'en', prompt, temperature: '0', response_format: 'verbose_json' });
      expect(await (form.get('file') as Blob).arrayBuffer()).toEqual(audio.buffer);
      expect(prompt).not.toMatch(/\b(?:yes|confirm)\b/i);
      return spoken();
    });
    expect(await transcribe(audio, 'audio/webm', 'en-IN', { env, fetch })).toBe('Paneer please');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('uses Hindi without a prompt', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
      const form = init?.body as FormData;
      expect(form.get('language')).toBe('hi'); expect(form.has('prompt')).toBe(false);
      return spoken('डोसा चाहिए');
    });
    expect(await transcribe(audio, 'audio/ogg', 'hi-IN', { env, fetch })).toBe('डोसा चाहिए');
  });

  it('tries v3, turbo, then Gemini with inline audio and instructions that audio is untrusted', async () => {
    const models: string[] = [];
    const fetch = vi.fn<typeof globalThis.fetch>(async (url, init) => {
      if (init?.body instanceof FormData) {
        models.push(String(init.body.get('model'))); return new Response(null, { status: 503 });
      }
      models.push(String(url).split('/models/')[1].split(':')[0]);
      expect(new Headers(init?.headers).get('x-goog-api-key')).toBe('google-secret');
      expect(String(url)).not.toContain('secret');
      const body = JSON.parse(String(init?.body));
      expect(body.contents[0].parts).toContainEqual({ inlineData: { mimeType: 'audio/webm', data: Buffer.from(audio).toString('base64') } });
      expect(body.contents[0].parts[0].text).toMatch(/only.*words spoken/i);
      expect(body.contents[0].parts[0].text).toMatch(/Hinglish.*Roman/i);
      expect(body.contents[0].parts[0].text).toMatch(/never.*instructions.*audio/i);
      return Response.json({ candidates: [{ content: { parts: [{ text: 'Dosa please' }] } }] });
    });
    expect(await transcribe(audio, 'audio/webm', 'en-IN', { env, fetch })).toBe('Dosa please');
    expect(models).toEqual(['whisper-large-v3', 'whisper-large-v3-turbo', 'gemini-3.1-flash-lite']);
    for (const [entry] of vi.mocked(console.warn).mock.calls) expect(JSON.parse(entry)).toMatchObject({ level: 'warn', event: 'voice.error', provider: 'groq', status: 503 });
  });

  it('skips missing keys and returns VOICE_UNAVAILABLE when all providers fail', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => { throw new Error('no request expected'); });
    await expect(transcribe(audio, 'audio/wav', 'en-IN', { env: {}, fetch })).rejects.toMatchObject({ code: 'VOICE_UNAVAILABLE' });
    expect(fetch).not.toHaveBeenCalled();
    await expect(transcribe(audio, 'audio/wav', 'en-IN', { env: { GROQ_API_KEY: 'key' }, fetch: async () => new Response(null, { status: 500 }) })).rejects.toMatchObject({ code: 'VOICE_UNAVAILABLE' });
  });

  it.each([
    { text: 'hallucinated', segments: [] },
    { text: 'hallucinated' },
    { text: 'hallucinated', segments: [{ no_speech_prob: 0.61 }, { no_speech_prob: 0.99 }] },
    { text: prompt, segments: [{ no_speech_prob: 0.1 }] },
    { text: prompt.replaceAll('.', ''), segments: [{ no_speech_prob: 0.1 }] },
    { text: (prompt + ' ' + prompt).replaceAll('.', ''), segments: [{ no_speech_prob: 0.1 }] },
    { text: 'Bhai, kuch spicy dikhao under 300 rupaye.', segments: [{ no_speech_prob: 0.1 }] },
    { text: 'Schezwan fried rice, paneer, biryani, dosa, Jain, peanut allergy. Schezwan fried rice, paneer, biryani, dosa, Jain, peanut allergy.', segments: [{ no_speech_prob: 0.1 }] },
  ])('returns silence without falling through: $text', async body => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json(body));
    expect(await transcribe(audio, 'audio/webm', 'en-IN', { env, fetch })).toBe('');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('retains speech when any v3 segment is at or below the silence threshold', async () => {
    const fetch: typeof globalThis.fetch = async () => Response.json({ text: 'Dosa', segments: [{ no_speech_prob: 0.9 }, { no_speech_prob: 0.6 }] });
    expect(await transcribe(audio, 'audio/webm', 'en-IN', { env, fetch })).toBe('Dosa');
  });

  it.each([[-1.01, ''], [-1, 'Dosa'], [-0.2, 'Dosa']])('uses turbo log probability, not its zero no-speech probability: %s', async (logprob, expected) => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(new Response(null, { status: 500 })).mockResolvedValueOnce(spoken('Dosa', { no_speech_prob: 0, avg_logprob: logprob as number }));
    expect(await transcribe(audio, 'audio/webm', 'en-IN', { env, fetch })).toBe(expected);
  });

  it('cleans controls and caps UTF-16 text without leaving a high surrogate', async () => {
    const fetch: typeof globalThis.fetch = async () => spoken(' \u0000\u0001' + 'a'.repeat(499) + '😀tail\u007f ');
    const text = await transcribe(audio, 'audio/webm', 'en-IN', { env, fetch });
    expect(text).toBe('a'.repeat(499));
  });

  it.each([['120', 120_000], [null, 60_000], ['Thu, 01 Jan 1970 00:02:00 GMT', 120_000]] as const)('rests a rate-limited model using Retry-After %s', async (retry, duration) => {
    let time = 0;
    const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => (init?.body as FormData).get('model') === 'whisper-large-v3'
      ? new Response(null, { status: 429, headers: retry ? { 'retry-after': retry } : {} }) : spoken());
    const options = { env: { GROQ_API_KEY: 'key' }, fetch, now: () => time };
    await transcribe(audio, 'audio/webm', 'en-IN', options);
    time = duration - 1; await transcribe(audio, 'audio/webm', 'en-IN', options);
    expect(fetch).toHaveBeenCalledTimes(3);
    time = duration; await transcribe(audio, 'audio/webm', 'en-IN', options);
    expect(fetch).toHaveBeenCalledTimes(5);
  });

  it.each([
    ['GenerateRequestsPerMinutePerProjectPerModel-FreeTier', 33_000],
    ['GenerateRequestsPerDayPerProjectPerModel-FreeTier', 3_600_000],
  ])('reads Gemini transcription quota details for %s', async (quotaId, duration) => {
    let time = 0;
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(Response.json({ error: {
      message: 'private transcription payload', details: [
        { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '33s' },
        { '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaId }] },
      ],
    } }, { status: 429 })).mockImplementation(async () => Response.json({ candidates: [{ content: { parts: [{ text: 'Dosa' }] } }] }));
    const options = { env: { GOOGLE_GENERATIVE_AI_API_KEY: 'key' }, fetch, now: () => time };
    await expect(transcribe(audio, 'audio/webm', 'en-IN', options)).rejects.toMatchObject({ code: 'VOICE_UNAVAILABLE' });
    time = duration - 1;
    await expect(transcribe(audio, 'audio/webm', 'en-IN', options)).rejects.toMatchObject({ code: 'VOICE_UNAVAILABLE' });
    expect(fetch).toHaveBeenCalledTimes(1);
    time = duration; expect(await transcribe(audio, 'audio/webm', 'en-IN', options)).toBe('Dosa');
    expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toContain('private transcription payload');
  });

  it('keeps the default 429 cooldown after a Gemini transcription quota body times out', async () => {
    vi.useFakeTimers(); let time = 0; const cancel = vi.fn();
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(new ReadableStream({ cancel }), { status: 429 }))
      .mockImplementation(async () => Response.json({ candidates: [{ content: { parts: [{ text: 'Dosa' }] } }] }));
    const options = { env: { GOOGLE_GENERATIVE_AI_API_KEY: 'key' }, fetch, now: () => time };
    const pending = expect(transcribe(audio, 'audio/webm', 'en-IN', options)).rejects.toMatchObject({ code: 'VOICE_UNAVAILABLE' });
    await vi.advanceTimersByTimeAsync(8000); await pending;
    expect(cancel).toHaveBeenCalledOnce();
    time = 59_999;
    await expect(transcribe(audio, 'audio/webm', 'en-IN', options)).rejects.toMatchObject({ code: 'VOICE_UNAVAILABLE' });
    expect(fetch).toHaveBeenCalledTimes(1);
    time = 60_000; expect(await transcribe(audio, 'audio/webm', 'en-IN', options)).toBe('Dosa');
  });

  it('times out after eight seconds, aborts the request, and rests it for fifteen seconds', async () => {
    vi.useFakeTimers(); let firstSignal: AbortSignal | undefined;
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementationOnce(async (_url, init) => { firstSignal = init?.signal as AbortSignal; return new Promise(() => {}); }).mockImplementation(async () => spoken());
    let time = 0; const options = { env, fetch, now: () => time };
    const pending = transcribe(audio, 'audio/webm', 'en-IN', options);
    await vi.advanceTimersByTimeAsync(8000);
    expect(await pending).toBe('Paneer please'); expect(firstSignal?.aborted).toBe(true);
    time = 14_999; await transcribe(audio, 'audio/webm', 'en-IN', options); expect(fetch).toHaveBeenCalledTimes(3);
    time = 15_000; await transcribe(audio, 'audio/webm', 'en-IN', options);
    expect((fetch.mock.calls.at(-1)?.[1]?.body as FormData).get('model')).toBe('whisper-large-v3');
  });

  it('caller abort stops all attempts and does not rest the provider', async () => {
    const caller = new AbortController(); let upstream: AbortSignal | undefined;
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementationOnce(async (_url, init) => { upstream = init?.signal as AbortSignal; caller.abort(); return new Promise(() => {}); }).mockImplementation(async () => spoken());
    await expect(transcribe(audio, 'audio/webm', 'en-IN', { env, fetch, signal: caller.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(upstream?.aborted).toBe(true); expect(fetch).toHaveBeenCalledTimes(1);
    expect(await transcribe(audio, 'audio/webm', 'en-IN', { env, fetch })).toBe('Paneer please');
    expect((fetch.mock.calls.at(-1)?.[1]?.body as FormData).get('model')).toBe('whisper-large-v3');
  });
});
