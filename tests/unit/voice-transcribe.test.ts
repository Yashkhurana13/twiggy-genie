import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let transcribe: typeof import('@/voice/transcribe').transcribe;
const audio = new Uint8Array(100);
const env = { GROQ_API_KEY: 'groq-secret', GOOGLE_GENERATIVE_AI_API_KEY: 'google-secret' };
const prompt = 'Kuch teekha, meetha ya halka dikhao, 300 rupaye ke andar. Schezwan fried rice, paneer, biryani, dosa, Jain, peanut allergy.';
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
    expect(await transcribe(audio, 'audio/webm', 'en-IN', { env, fetch })).toEqual({ text: 'Paneer please', confident: true });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('uses Hindi without a prompt', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
      const form = init?.body as FormData;
      expect(form.get('language')).toBe('hi'); expect(form.has('prompt')).toBe(false);
      return spoken('डोसा चाहिए');
    });
    expect(await transcribe(audio, 'audio/ogg', 'hi-IN', { env, fetch })).toEqual({ text: 'डोसा चाहिए', confident: true });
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
    expect(await transcribe(audio, 'audio/webm', 'en-IN', { env, fetch })).toEqual({ text: 'Dosa please', confident: false });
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
    { text: 'hallucinated', segments: [{ no_speech_prob: 0.61 }, { no_speech_prob: 0.99 }] },
    { text: prompt, segments: [{ no_speech_prob: 0.1 }] },
    { text: prompt.replaceAll('.', ''), segments: [{ no_speech_prob: 0.1 }] },
    { text: (prompt + ' ' + prompt).replaceAll('.', ''), segments: [{ no_speech_prob: 0.1 }] },
    { text: 'Kuch teekha, meetha ya halka dikhao, 300 rupaye ke andar.', segments: [{ no_speech_prob: 0.1 }] },
    { text: 'Kuch teekha, meetha ya halka dikhao, 300 rupaye ke andar. Kuch teekha, meetha ya halka dikhao, 300 rupaye ke andar.', segments: [{ no_speech_prob: 0.1 }] },
    { text: 'Schezwan fried rice, paneer, biryani, dosa, Jain, peanut allergy. Schezwan fried rice, paneer, biryani, dosa, Jain, peanut allergy.', segments: [{ no_speech_prob: 0.1 }] },
  ])('returns silence without falling through: $text', async body => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json(body));
    expect(await transcribe(audio, 'audio/webm', 'en-IN', { env, fetch })).toEqual({ text: '', confident: false });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('keeps a customer sentence that shares words with the hint', async () => {
    const fetch: typeof globalThis.fetch = async () => spoken('Kuch teekha dikhao');
    expect(await transcribe(audio, 'audio/webm', 'en-IN', { env, fetch })).toEqual({ text: 'Kuch teekha dikhao', confident: true });
  });

  it('retains speech when any v3 segment is at or below the silence threshold', async () => {
    const fetch: typeof globalThis.fetch = async () => Response.json({ text: 'Dosa', segments: [{ no_speech_prob: 0.9 }, { no_speech_prob: 0.6 }] });
    expect(await transcribe(audio, 'audio/webm', 'en-IN', { env, fetch })).toEqual({ text: 'Dosa', confident: false });
  });

  it.each([
    ['Han', 'haan'], ['Han.', 'haan'], ['HAN!', 'haan'],
    ['Han kardu.', 'haan kar do'], ['Haan kardo.', 'haan kar do'], ['han kar du', 'haan kar do'],
    ['Yes.', 'Yes.'], ['No.', 'No.'], ['हाँ', 'हाँ'], ['नहीं', 'नहीं'],
  ])('keeps a real short answer despite high no-speech probability: %s', async (text, expected) => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => spoken(text, { no_speech_prob: 0.86, avg_logprob: -0.63 }));
    expect(await transcribe(audio, 'audio/webm', 'en-IN', { env, fetch })).toEqual({ text: expected, confident: true });
    expect(fetch).toHaveBeenCalledOnce();
  });

  it.each(['Han kardu two dosas.', 'Han?', 'Han kardu?', 'Yes, but change the address.', 'Dosa please'])('does not turn other high-no-speech text into an answer: %s', async text => {
    const fetch: typeof globalThis.fetch = async () => spoken(text, { no_speech_prob: 0.86, avg_logprob: -0.4 });
    expect(await transcribe(audio, 'audio/webm', 'en-IN', { env, fetch })).toEqual({ text: '', confident: false });
  });

  it.each([
    [0.6, -0.2, true], [0.94, -0.63, true], [0.95, -0.4, false], [0.99, -0.4, false],
    [0.8, -1, false], [0.8, -1.01, false], [undefined, -0.2, false], [0.8, undefined, false],
  ])('requires both scores and strict confidence thresholds: %s / %s', async (no_speech_prob, avg_logprob, confident) => {
    const fetch: typeof globalThis.fetch = async () => Response.json({ text: 'Yes.', segments: [{ text: 'Yes.', no_speech_prob, avg_logprob }] });
    expect(await transcribe(audio, 'audio/webm', 'en-IN', { env, fetch })).toEqual({ text: 'Yes.', confident });
  });

  it.each([undefined, []])('keeps scoreless speech without confidence: %j', async segments => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({ text: 'hallucinated', segments }));
    expect(await transcribe(audio, 'audio/webm', 'en-IN', { env, fetch })).toEqual({ text: 'hallucinated', confident: false });
    expect(fetch).toHaveBeenCalledOnce();
  });

  it.each(['you', 'Thank you.', 'Thanks for watching!', 'Thank you for watching.', 'Bye.', 'Altyazı M.K.', 'Subtitles by the Amara.org community.', 'Please subscribe.'])('filters a known Whisper silence phrase: %s', async text => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => spoken(text, { no_speech_prob: 0.7, avg_logprob: -0.37 }));
    expect(await transcribe(audio, 'audio/webm', 'en-IN', { env, fetch })).toEqual({ text: '', confident: false });
    expect(fetch).toHaveBeenCalledOnce();
  });

  it.each(['you', 'Thank you.', 'Altyazı M.K.', 'Thanks for watching.'])('filters turbo silence phrases even with strong scores and zero no-speech: %s', async text => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(new Response(null, { status: 500 })).mockResolvedValueOnce(spoken(text, { no_speech_prob: 0, avg_logprob: -0.2 }));
    expect(await transcribe(audio, 'audio/webm', 'en-IN', { env, fetch })).toEqual({ text: '', confident: false });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('keeps a low-no-speech thank you from v3', async () => {
    const fetch: typeof globalThis.fetch = async () => spoken('Thank you.', { no_speech_prob: 0.6, avg_logprob: -0.2 });
    expect(await transcribe(audio, 'audio/webm', 'en-IN', { env, fetch })).toEqual({ text: 'Thank you.', confident: true });
  });

  it.each(['.', '123!', '👍', '…'])('returns silence for text without a letter: %s', async text => {
    const fetch: typeof globalThis.fetch = async () => spoken(text);
    expect(await transcribe(audio, 'audio/webm', 'en-IN', { env, fetch })).toEqual({ text: '', confident: false });
  });

  it('drops only silent segments and derives confidence from every kept segment', async () => {
    const fetch: typeof globalThis.fetch = async () => Response.json({ text: 'You. Han. Thank you. No.', segments: [
      { text: 'You.', no_speech_prob: 0.9, avg_logprob: -1.3 },
      { text: ' Han.', no_speech_prob: 0.86, avg_logprob: -0.33 },
      { text: ' Thank you.', no_speech_prob: 0.7, avg_logprob: -0.5 },
      { text: ' No.', no_speech_prob: 0.9, avg_logprob: -0.6 },
    ] });
    expect(await transcribe(audio, 'audio/webm', 'en-IN', { env, fetch })).toEqual({ text: 'haan No.', confident: true });
  });

  it('does not let a strong segment mask a low-confidence kept segment', async () => {
    const fetch: typeof globalThis.fetch = async () => Response.json({ text: 'Yes. Please.', segments: [
      { text: 'Yes.', no_speech_prob: 0.8, avg_logprob: -0.4 },
      { text: ' Please.', no_speech_prob: 0.2, avg_logprob: -1 },
    ] });
    expect(await transcribe(audio, 'audio/webm', 'en-IN', { env, fetch })).toEqual({ text: 'Yes. Please.', confident: false });
  });

  it.each([false, true])('does not confidently confirm after dropping real words (turbo: %s)', async turbo => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    if (turbo) fetch.mockResolvedValueOnce(new Response(null, { status: 500 }));
    fetch.mockImplementation(async () => Response.json({ text: 'Yes, but make it two', segments: [
      { text: 'Yes,', no_speech_prob: 0.1, avg_logprob: -0.2 },
      { text: ' but make it two', no_speech_prob: 0.9, avg_logprob: -1.2 },
    ] }));
    expect(await transcribe(audio, 'audio/webm', 'en-IN', { env, fetch })).toEqual({ text: 'Yes,', confident: false });
  });

  it.each([false, true])('keeps confidence when only empty text, punctuation, hints and silence phrases are dropped (turbo: %s)', async turbo => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    if (turbo) fetch.mockResolvedValueOnce(new Response(null, { status: 500 }));
    fetch.mockImplementation(async () => Response.json({ text: 'Yes,', segments: [
      { text: 'Yes,', no_speech_prob: 0.1, avg_logprob: -0.2 },
      ...['', ' \u0000 ', '.', prompt, ' Thank you.'].map(text => ({ text, no_speech_prob: 0.9, avg_logprob: -1.2 })),
    ] }));
    expect(await transcribe(audio, 'audio/webm', 'en-IN', { env, fetch })).toEqual({ text: 'Yes,', confident: true });
  });

  it.each([false, true])('rejects excessive Groq duration before returning text or trying another provider (turbo: %s)', async turbo => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    if (turbo) fetch.mockResolvedValueOnce(new Response(null, { status: 500 }));
    fetch.mockImplementation(async () => Response.json({ text: 'Yes.', duration: 25.01, segments: [{ no_speech_prob: 0.1, avg_logprob: -0.2 }] }));
    await expect(transcribe(audio, 'audio/ogg', 'en-IN', { env, fetch })).rejects.toMatchObject({ code: 'INVALID_INPUT', message: 'The recording is too long.', nextStep: 'Keep each message under 20 seconds.' });
    expect(fetch).toHaveBeenCalledTimes(turbo ? 2 : 1);
  });

  it('allows exactly 25 seconds of Groq audio', async () => {
    const fetch: typeof globalThis.fetch = async () => Response.json({ text: 'Dosa', duration: 25, segments: [{ no_speech_prob: 0.1, avg_logprob: -0.2 }] });
    expect(await transcribe(audio, 'audio/webm', 'en-IN', { env, fetch })).toEqual({ text: 'Dosa', confident: true });
  });

  it.each(['audio/webm', 'audio/mp4', 'audio/ogg'])('rejects excessive Gemini audio using AUDIO prompt tokens: %s', async mimeType => {
    const { RecordingTooLong } = await import('@/voice/providers');
    const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => init?.body instanceof FormData
      ? new Response(null, { status: 503 })
      : Response.json({ candidates: [{ content: { parts: [{ text: 'Yes.' }] } }], usageMetadata: {
        promptTokensDetails: [{ modality: 'TEXT', tokenCount: 32 }, { modality: 'AUDIO', tokenCount: 801 }],
      } }));
    const pending = transcribe(audio, mimeType, 'en-IN', { env, fetch });
    await expect(pending).rejects.toBeInstanceOf(RecordingTooLong);
    await expect(pending).rejects.toMatchObject({ duration: 25.03125, code: 'INVALID_INPUT', message: 'The recording is too long.', nextStep: 'Keep each message under 20 seconds.' });
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it.each([
    undefined, null, {}, { promptTokensDetails: {} }, { promptTokensDetails: [] },
    { promptTokensDetails: [null, {}, { modality: 'TEXT', tokenCount: 9000 }] },
    { promptTokensDetails: [{ modality: 'AUDIO', tokenCount: '801' }] },
    { promptTokensDetails: [{ modality: 'AUDIO', tokenCount: null }] },
    { promptTokensDetails: [{ modality: 'AUDIO', tokenCount: -1 }] },
    { promptTokensDetails: [{ modality: 'AUDIO', tokenCount: 800 }] },
  ])('preserves Gemini transcription for absent, invalid or at-limit duration metadata: %j', async usageMetadata => {
    const fetch: typeof globalThis.fetch = async () => Response.json({ candidates: [{ content: { parts: [{ text: 'Dosa' }] } }], usageMetadata });
    expect(await transcribe(audio, 'audio/webm', 'en-IN', { env: { GOOGLE_GENERATIVE_AI_API_KEY: 'key' }, fetch })).toEqual({ text: 'Dosa', confident: false });
  });

  it.each(['.', '123'])('also filters letterless Gemini text: %s', async text => {
    const fetch: typeof globalThis.fetch = async () => Response.json({ candidates: [{ content: { parts: [{ text }] } }] });
    expect(await transcribe(audio, 'audio/webm', 'en-IN', { env: { GOOGLE_GENERATIVE_AI_API_KEY: 'key' }, fetch })).toEqual({ text: '', confident: false });
  });

  it.each([[-1.01, ''], [-1, 'Dosa'], [-0.2, 'Dosa']])('uses turbo log probability, not its zero no-speech probability: %s', async (logprob, expected) => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(new Response(null, { status: 500 })).mockResolvedValueOnce(spoken('Dosa', { no_speech_prob: 0, avg_logprob: logprob as number }));
    expect(await transcribe(audio, 'audio/webm', 'en-IN', { env, fetch })).toEqual({ text: expected, confident: logprob > -1 });
  });

  it('cleans controls and caps UTF-16 text without leaving a high surrogate', async () => {
    const fetch: typeof globalThis.fetch = async () => spoken(' \u0000\u0001' + 'a'.repeat(499) + '😀tail\u007f ');
    const text = await transcribe(audio, 'audio/webm', 'en-IN', { env, fetch });
    expect(text).toEqual({ text: 'a'.repeat(499), confident: true });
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
    time = duration; expect(await transcribe(audio, 'audio/webm', 'en-IN', options)).toEqual({ text: 'Dosa', confident: false });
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
    time = 60_000; expect(await transcribe(audio, 'audio/webm', 'en-IN', options)).toEqual({ text: 'Dosa', confident: false });
  });

  it('times out after eight seconds, aborts the request, and rests it for fifteen seconds', async () => {
    vi.useFakeTimers(); let firstSignal: AbortSignal | undefined;
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementationOnce(async (_url, init) => { firstSignal = init?.signal as AbortSignal; return new Promise(() => {}); }).mockImplementation(async () => spoken());
    let time = 0; const options = { env, fetch, now: () => time };
    const pending = transcribe(audio, 'audio/webm', 'en-IN', options);
    await vi.advanceTimersByTimeAsync(8000);
    expect(await pending).toEqual({ text: 'Paneer please', confident: true }); expect(firstSignal?.aborted).toBe(true);
    time = 14_999; await transcribe(audio, 'audio/webm', 'en-IN', options); expect(fetch).toHaveBeenCalledTimes(3);
    time = 15_000; await transcribe(audio, 'audio/webm', 'en-IN', options);
    expect((fetch.mock.calls.at(-1)?.[1]?.body as FormData).get('model')).toBe('whisper-large-v3');
  });

  it('caller abort stops all attempts and does not rest the provider', async () => {
    const caller = new AbortController(); let upstream: AbortSignal | undefined;
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementationOnce(async (_url, init) => { upstream = init?.signal as AbortSignal; caller.abort(); return new Promise(() => {}); }).mockImplementation(async () => spoken());
    await expect(transcribe(audio, 'audio/webm', 'en-IN', { env, fetch, signal: caller.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(upstream?.aborted).toBe(true); expect(fetch).toHaveBeenCalledTimes(1);
    expect(await transcribe(audio, 'audio/webm', 'en-IN', { env, fetch })).toEqual({ text: 'Paneer please', confident: true });
    expect((fetch.mock.calls.at(-1)?.[1]?.body as FormData).get('model')).toBe('whisper-large-v3');
  });
});
