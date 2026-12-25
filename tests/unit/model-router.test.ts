import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { APICallError, generateText, streamText } from 'ai';
import { MockLanguageModelV4, simulateReadableStream } from 'ai/test';
import { AllModelsBusy, createRouter, defaultCandidates, type Candidate } from '@/genie/model-router';

type Model = Candidate['model'];
type Call = Parameters<Model['doGenerate']>[0];
type Part = Awaited<ReturnType<Model['doStream']>>['stream'] extends ReadableStream<infer P> ? P : never;
const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
};
const answer: Awaited<ReturnType<Model['doGenerate']>> = {
  content: [{ type: 'text', text: 'Try the dosa.' }],
  finishReason: { unified: 'stop', raw: 'stop' }, usage, warnings: [],
};
const call: Call = { prompt: [{ role: 'user', content: [{ type: 'text', text: 'Dinner?' }] }] };
const failure = (statusCode: number, responseHeaders?: Record<string, string>) => new APICallError({
  message: 'Provider unavailable', url: 'https://provider.invalid', requestBodyValues: {}, statusCode, responseHeaders,
});
const candidate = (id: string, config: ConstructorParameters<typeof MockLanguageModelV4>[0] = {}): Candidate => ({
  id, model: new MockLanguageModelV4({ doGenerate: answer, ...config }),
});
async function collect(stream: ReadableStream<Part>) {
  const reader = stream.getReader();
  const parts: Part[] = [];
  for (;;) {
    const part = await reader.read();
    if (part.done) return parts;
    parts.push(part.value);
  }
}
beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(() => {}); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('model router', () => {
  it.each([400, 401, 403, 404, 408, 409, 413, 422, 429, 500, 502, 503])('fails over on HTTP %s through the real SDK', async (status) => {
    const first = candidate('first', { doGenerate: async () => { throw failure(status); } });
    const router = createRouter([first, candidate('second')]);
    const result = await generateText({ model: router, prompt: 'Dinner?', maxRetries: 0 });
    expect(result.text).toBe('Try the dosa.');
    expect(router.lastUsed()).toBe('second');
  });

  it.each([undefined, '120', 'Fri, 25 Dec 2026 10:02:00 GMT', 'bad'])('honours cooldown with retry-after %s', async (retryAfter) => {
    let time = Date.parse('2026-12-25T10:00:00Z');
    const generate = vi.fn().mockRejectedValueOnce(failure(429, retryAfter ? { 'Retry-After': retryAfter } : undefined)).mockResolvedValue(answer);
    const router = createRouter([candidate('first', { doGenerate: generate }), candidate('second')], () => time);
    await router.doGenerate(call);
    time += 59_999;
    await router.doGenerate(call);
    expect(generate).toHaveBeenCalledTimes(1);
    time += retryAfter === '120' || retryAfter?.startsWith('Fri') ? 60_001 : 1;
    await router.doGenerate(call);
    expect(generate).toHaveBeenCalledTimes(2);
    expect(router.lastUsed()).toBe('first');
  });

  it('skips the first stalled model after seven seconds even if it ignores abort', async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    const router = createRouter([
      candidate('stalled', { doGenerate: (options) => { signal = options.abortSignal; return new Promise(() => {}); } }),
      candidate('second'),
    ]);
    const result = router.doGenerate(call);
    await vi.advanceTimersByTimeAsync(6999);
    expect(router.lastUsed()).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(router.lastUsed()).toBe('second');
    expect(await result).toEqual(answer);
    expect(signal?.aborted).toBe(true);
    expect(router.lastUsed()).toBe('second');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('fails over when a provider reports its own timeout', async () => {
    const router = createRouter([
      candidate('timeout', { doGenerate: async () => { throw new DOMException('Timed out', 'TimeoutError'); } }), candidate('next'),
    ]);
    expect(await router.doGenerate(call)).toEqual(answer);
    expect(router.lastUsed()).toBe('next');
  });

  it('propagates caller cancellation without trying any model or logging', async () => {
    const next = vi.fn().mockResolvedValue(answer);
    const router = createRouter([candidate('next', { doGenerate: next })]);
    const controller = new AbortController();
    controller.abort();
    await expect(router.doGenerate({ ...call, abortSignal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(next).not.toHaveBeenCalled();
    expect(console.warn).not.toHaveBeenCalled();
  });

  it.each<[number | 'network' | 'timeout' | 'empty', number]>([
    [400, 0], [413, 0], [422, 0], [401, 600_000], [403, 600_000], [404, 600_000],
    [408, 60_000], [409, 60_000], [429, 60_000], [500, 60_000], [502, 15_000], [503, 15_000], [504, 15_000],
    ['network', 60_000], ['timeout', 30_000], ['empty', 60_000],
  ])('rests %s for exactly %s ms', async (kind, restMs) => {
    let time = 0;
    const generate = vi.fn().mockImplementationOnce(async () => {
      if (kind === 'empty') return { ...answer, content: [] };
      if (kind === 'network') throw new TypeError('fetch failed: SECRET');
      if (kind === 'timeout') throw new DOMException('SECRET', 'TimeoutError');
      throw failure(kind);
    }).mockResolvedValue(answer);
    const router = createRouter([candidate('first', { doGenerate: generate }), candidate('next')], () => time);
    expect(await router.doGenerate(call)).toEqual(answer);
    expect(router.lastUsed()).toBe('next');
    if (restMs) {
      time = restMs - 1;
      await router.doGenerate(call);
      expect(generate).toHaveBeenCalledTimes(1);
    }
    time = restMs;
    await router.doGenerate(call);
    expect(generate).toHaveBeenCalledTimes(2);
    expect(router.lastUsed()).toBe('first');
  });

  it.each([400, 401, 409, 502, 503, 504])('honours retry-after even for HTTP %s', async (status) => {
    let time = 0;
    const generate = vi.fn().mockRejectedValueOnce(failure(status, { 'retry-after': '5' })).mockResolvedValue(answer);
    const router = createRouter([candidate('first', { doGenerate: generate }), candidate('next')], () => time);
    await router.doGenerate(call);
    time = 4999;
    await router.doGenerate(call);
    expect(generate).toHaveBeenCalledTimes(1);
    time = 5000;
    await router.doGenerate(call);
    expect(router.lastUsed()).toBe('first');
  });

  it.each([[], [{ type: 'text' as const, text: '   ' }], [{ type: 'reasoning' as const, text: 'Thinking.' }]].map((content) => ({ content })))('rejects an empty generation: %j', async ({ content }) => {
    const router = createRouter([candidate('empty', { doGenerate: { ...answer, content } }), candidate('next')]);
    await router.doGenerate(call);
    expect(router.lastUsed()).toBe('next');
  });

  it.each<Part[]>([
    [], [{ type: 'stream-start', warnings: [] }],
    [{ type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: ' ' }, { type: 'text-end', id: 't' }, { type: 'finish', usage, finishReason: { unified: 'stop', raw: 'stop' } }],
  ])('rejects an empty stream before sending any output: %j', async (...parts) => {
    const router = createRouter([
      candidate('empty', { doStream: { stream: simulateReadableStream({ chunks: parts, initialDelayInMs: null, chunkDelayInMs: null }) } }),
      candidate('next', { doStream: { stream: simulateReadableStream<Part>({ chunks: [{ type: 'text-delta', id: 't', delta: 'Dinner.' }], initialDelayInMs: null, chunkDelayInMs: null }) } }),
    ]);
    expect(await collect((await router.doStream(call)).stream)).toEqual([{ type: 'text-delta', id: 't', delta: 'Dinner.' }]);
    expect(router.lastUsed()).toBe('next');
  });

  it('throws AllModelsBusy after non-retryable HTTP errors, a network error and an empty result', async () => {
    const router = createRouter([
      candidate('bad', { doGenerate: async () => { throw failure(400); } }),
      candidate('network', { doGenerate: async () => { throw new Error('SECRET'); } }),
      candidate('empty', { doGenerate: { ...answer, content: [] } }),
    ]);
    await expect(router.doGenerate(call)).rejects.toBeInstanceOf(AllModelsBusy);
  });

  it('logs only safe model identity and status, excluding request data and provider errors', async () => {
    const router = createRouter([candidate('google:gemini-3.5-flash-lite', { doGenerate: async () => { throw new APICallError({
      message: 'SECRET MESSAGE', statusCode: 401, url: 'https://SECRET',
      requestBodyValues: { apiKey: 'SECRET KEY', prompt: 'SECRET REQUEST' }, responseBody: 'SECRET RESPONSE',
    }); } }), candidate('next')]);
    await router.doGenerate(call);
    expect(console.warn).toHaveBeenCalledTimes(1);
    expect(JSON.parse(vi.mocked(console.warn).mock.calls[0][0])).toEqual({ level: 'warn', event: 'model.error', provider: 'google', model: 'gemini-3.5-flash-lite', status: 401 });
  });

  it.each([
    [{}, 'Daily quota exhausted', 1_800_000],
    [{ 'x-ratelimit-reset-requests': '2h3m4s' }, 'Requests per day (RPD) exhausted', 7_384_000],
    [{ 'x-ratelimit-reset': '2026-12-25T12:00:00Z' }, 'GenerateRequestsPerDay quota exceeded', 7_200_000],
    [{ 'x-ratelimit-reset': '1798200000' }, 'Daily quota exhausted', 7_200_000],
    [{ 'retry-after': '3600' }, 'Tokens per day exhausted', 3_600_000],
  ] as const)('rests daily quota failures until reset: %j', async (headers, message, restMs) => {
    const start = Date.parse('2026-12-25T10:00:00Z');
    let time = start;
    const generate = vi.fn().mockRejectedValueOnce(new APICallError({
      message, statusCode: 429, url: 'https://provider.invalid', requestBodyValues: {}, responseHeaders: headers,
    })).mockResolvedValue(answer);
    const router = createRouter([candidate('daily', { doGenerate: generate }), candidate('next')], () => time);
    await router.doGenerate(call);
    time = start + restMs - 1;
    await router.doGenerate(call);
    expect(generate).toHaveBeenCalledTimes(1);
    time++;
    await router.doGenerate(call);
    expect(router.lastUsed()).toBe('daily');
  });

  it('reads daily reset information from a structured provider error body', async () => {
    let time = 0;
    const generate = vi.fn().mockRejectedValueOnce(new APICallError({
      message: 'Too many requests', statusCode: 429, url: 'https://provider.invalid', requestBodyValues: {},
      responseBody: JSON.stringify({ error: { message: 'Daily quota exhausted', details: [{ retryDelay: '7200s' }] } }),
    })).mockResolvedValue(answer);
    const router = createRouter([candidate('daily', { doGenerate: generate }), candidate('next')], () => time);
    await router.doGenerate(call);
    time = 7_199_999;
    await router.doGenerate(call);
    expect(generate).toHaveBeenCalledTimes(1);
    time++;
    await router.doGenerate(call);
    expect(router.lastUsed()).toBe('daily');
  });

  it('keeps moving when provider error metadata cannot be serialized', async () => {
    const data: { self?: unknown } = {};
    data.self = data;
    const router = createRouter([candidate('first', { doGenerate: async () => { throw new APICallError({
      message: 'Too many requests', statusCode: 429, url: 'https://provider.invalid', requestBodyValues: {}, data,
    }); } }), candidate('next')]);
    expect(await router.doGenerate(call)).toEqual(answer);
    expect(router.lastUsed()).toBe('next');
  });

  it('throws AllModelsBusy when every model fails or is cooling down', async () => {
    const generate = vi.fn().mockRejectedValue(failure(503));
    const router = createRouter([candidate('only', { doGenerate: generate })], () => 0);
    expect(router.lastUsed()).toBeNull();
    await expect(router.doGenerate(call)).rejects.toBeInstanceOf(AllModelsBusy);
    await expect(router.doGenerate(call)).rejects.toBeInstanceOf(AllModelsBusy);
    expect(generate).toHaveBeenCalledTimes(1);
    await expect(createRouter([]).doGenerate(call)).rejects.toBeInstanceOf(AllModelsBusy);
    await expect(createRouter([]).doStream(call)).rejects.toBeInstanceOf(AllModelsBusy);
  });

  it('drops only provider metadata on a switch, including across steps', async () => {
    const metadata = { google: { thoughtSignature: 'old-signature' } };
    const options: Call = {
      providerOptions: metadata,
      prompt: [
        { role: 'assistant', providerOptions: metadata, content: [{ type: 'tool-call', toolCallId: '1', toolName: 'view_cart', input: {}, providerOptions: metadata }] },
        { role: 'tool', content: [{ type: 'tool-result', toolCallId: '1', toolName: 'view_cart', providerOptions: metadata, output: { type: 'json', providerOptions: metadata, value: { providerOptions: 'business data' } } }] },
      ],
    };
    const first = candidate('first', { doGenerate: async () => { throw failure(429); } });
    const second = candidate('second');
    const router = createRouter([first, second], () => 0);
    await router.doGenerate(options);
    await router.doGenerate(options);
    const received = (second.model as MockLanguageModelV4).doGenerateCalls;
    for (const input of received) {
      expect(input.providerOptions).toBeUndefined();
      expect(input.prompt[0].providerOptions).toBeUndefined();
      expect(input.prompt[0].content[0]).not.toHaveProperty('providerOptions');
      expect(input.prompt[1].content[0]).toMatchObject({ output: { value: { providerOptions: 'business data' } } });
      expect(JSON.stringify(input)).not.toContain('old-signature');
    }
    expect(options.providerOptions).toEqual(metadata);
  });

  it('preserves metadata for successive steps on the same actual model', async () => {
    const model = new MockLanguageModelV4({ provider: 'google.generative-ai', doGenerate: answer });
    const router = createRouter([{ id: 'google:one', model }]);
    const options = { ...call, providerOptions: { google: { thoughtSignature: 'keep' } } };
    await router.doGenerate(options);
    await router.doGenerate(options);
    expect(model.doGenerateCalls[1].providerOptions).toEqual({ google: { thoughtSignature: 'keep' } });
  });

  it.each(['generate', 'stream'] as const)('applies candidate defaults after stripping foreign options on every %s call', async (mode) => {
    const model = new MockLanguageModelV4({
      provider: 'groq.chat', doGenerate: answer,
      doStream: async () => ({ stream: simulateReadableStream<Part>({
        chunks: [{ type: 'text-delta', id: 't', delta: 'Try the dosa.' }],
        initialDelayInMs: null, chunkDelayInMs: null,
      }) }),
    });
    const defaults = { groq: { reasoningEffort: 'low' } };
    const router = createRouter([
      candidate('google:first', { doGenerate: async () => { throw failure(503); }, doStream: async () => { throw failure(503); } }),
      { id: 'groq:next', model, providerOptions: defaults },
    ], () => 0);
    const invoke = async (input: Call) => {
      if (mode === 'generate') await router.doGenerate(input);
      else await collect((await router.doStream(input)).stream);
    };
    const input = { ...call, providerOptions: { google: { thoughtSignature: 'foreign' } } };
    await invoke(input); // Failover strips metadata before applying this candidate's defaults.
    await invoke(input); // Defaults also survive subsequent calls on the same model.
    await invoke({ ...input, providerOptions: { ...input.providerOptions, groq: { parallelToolCalls: false } } });
    await invoke({ ...call, providerOptions: { groq: { reasoningEffort: 'medium' } } });
    const received = mode === 'generate' ? model.doGenerateCalls : model.doStreamCalls;
    expect(received.map((options) => options.providerOptions)).toEqual([
      defaults, defaults, { groq: { reasoningEffort: 'low', parallelToolCalls: false } },
      { groq: { reasoningEffort: 'medium' } },
    ]);
    expect(input.providerOptions).toEqual({ google: { thoughtSignature: 'foreign' } });
    expect(defaults).toEqual({ groq: { reasoningEffort: 'low' } });
  });

  it('returns a complete fallback stream through the real SDK', async () => {
    const router = createRouter([
      candidate('first', { doStream: async () => { throw failure(429); } }),
      candidate('next', { doStream: { stream: simulateReadableStream<Part>({ chunks: [
        { type: 'stream-start', warnings: [] }, { type: 'text-start', id: 't' },
        { type: 'text-delta', id: 't', delta: 'Try the dosa.' }, { type: 'text-end', id: 't' },
        { type: 'finish', usage, finishReason: { unified: 'stop', raw: 'stop' } },
      ], initialDelayInMs: null, chunkDelayInMs: null }) } }),
    ]);
    const result = streamText({ model: router, prompt: 'Dinner?', maxRetries: 0 });
    expect(await result.text).toBe('Try the dosa.');
    expect(router.lastUsed()).toBe('next');
  });

  it.each(['throw', 'error part', 'stall'] as const)('retries a stream before output on %s', async (kind) => {
    vi.useFakeTimers();
    const parts: Part[] = [{ type: 'stream-start', warnings: [] }, { type: 'text-delta', id: 't', delta: 'Dosa' }];
    const first = candidate('first', { doStream: async () => {
      if (kind === 'throw') throw failure(503);
      return { stream: kind === 'error part'
        ? simulateReadableStream({ chunks: [{ type: 'stream-start', warnings: [] }, { type: 'error', error: failure(429) }], initialDelayInMs: null, chunkDelayInMs: null })
        : new ReadableStream({ start(c) { c.enqueue({ type: 'stream-start', warnings: [] }); } }),
      };
    } });
    const router = createRouter([first, candidate('second', { doStream: { stream: simulateReadableStream({ chunks: parts, initialDelayInMs: null, chunkDelayInMs: null }) } })]);
    const result = Promise.resolve(router.doStream(call)).then(({ stream }) => collect(stream));
    await vi.advanceTimersByTimeAsync(15_000);
    expect(await result).toEqual(parts);
    expect(router.lastUsed()).toBe('second');
  });

  it.each<Part>([{ type: 'text-delta', id: 't', delta: 'Dosa' }, { type: 'tool-input-start', id: 't', toolName: 'add_to_cart' }])('never restarts a stream after output: %j', async (output) => {
    const next = vi.fn();
    const router = createRouter([
      candidate('first', { doStream: { stream: simulateReadableStream({ chunks: [
        output, { type: 'error', error: failure(503) },
      ], initialDelayInMs: null, chunkDelayInMs: null }) } }),
      candidate('next', { doStream: next }),
    ]);
    const { stream } = await router.doStream(call);
    const reader = stream.getReader();
    expect((await reader.read()).value).toEqual(output);
    await expect(reader.read()).rejects.toMatchObject({ statusCode: 503 });
    expect(next).not.toHaveBeenCalled();
  });

  it('cancels a live stream when the caller aborts after the first output', async () => {
    const controller = new AbortController();
    const cancelled = vi.fn();
    const router = createRouter([candidate('only', { doStream: { stream: new ReadableStream<Part>({
      start(c) { c.enqueue({ type: 'text-delta', id: 't', delta: 'Dosa' }); }, cancel: cancelled,
    }) } })]);
    const { stream } = await router.doStream({ ...call, abortSignal: controller.signal });
    const reader = stream.getReader();
    await reader.read();
    const pending = reader.read();
    const assertion = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    controller.abort();
    await assertion;
    expect(cancelled).toHaveBeenCalledTimes(1);
  });

  it('lets a stream that already started wait for its next output without ending or replaying it', async () => {
    vi.useFakeTimers();
    const cancelled = vi.fn();
    const router = createRouter([
      candidate('stalled', { doStream: { stream: new ReadableStream<Part>({
        start(c) {
          c.enqueue({ type: 'text-delta', id: 't', delta: 'Dosa' });
          setTimeout(() => { c.enqueue({ type: 'text-delta', id: 't', delta: ' is available.' }); c.close(); }, 25_000);
        }, cancel: cancelled,
      }) } }), candidate('next'),
    ], () => 0);
    const { stream } = await router.doStream(call);
    const reader = stream.getReader();
    await reader.read();
    const received = reader.read().then(part => ({ part }), error => ({ error }));
    await vi.advanceTimersByTimeAsync(20_000);
    expect(cancelled).not.toHaveBeenCalled(); expect(router.lastUsed()).toBe('stalled');
    await vi.advanceTimersByTimeAsync(5000);
    expect(await received).toEqual({ part: { value: { type: 'text-delta', id: 't', delta: ' is available.' }, done: false } });
    expect((await reader.read()).done).toBe(true);
  });
  it('waits ten seconds for later models, including when the first model is resting', async () => {
    vi.useFakeTimers();
    const stalled = vi.fn(() => new Promise<never>(() => {}));
    const router = createRouter([candidate('first', { doGenerate: async () => { throw failure(401); } }), candidate('later', { doGenerate: stalled }), candidate('last')]);
    for (let turn = 0; turn < 2; turn++) {
      if (turn) await vi.advanceTimersByTimeAsync(30_000);
      const result = router.doGenerate(call);
      await vi.advanceTimersByTimeAsync(9999);
      expect(router.lastUsed()).toBe(turn ? 'last' : null);
      await vi.advanceTimersByTimeAsync(1);
      expect(router.lastUsed()).toBe('last');
      expect(await result).toEqual(answer); expect(router.lastUsed()).toBe('last');
    }
    expect(stalled).toHaveBeenCalledTimes(2);
  });
  it('rests a timed-out model for thirty seconds before trying it again', async () => {
    vi.useFakeTimers();
    const generate = vi.fn().mockImplementationOnce(() => new Promise(() => {})).mockResolvedValue(answer);
    const router = createRouter([candidate('first', { doGenerate: generate }), candidate('next')]);
    const first = router.doGenerate(call); await vi.advanceTimersByTimeAsync(7000);
    expect(router.lastUsed()).toBe('next'); await first;
    await vi.advanceTimersByTimeAsync(29_999); await router.doGenerate(call);
    expect(generate).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1); await router.doGenerate(call);
    expect(generate).toHaveBeenCalledTimes(2); expect(router.lastUsed()).toBe('first');
  });
});

describe('configured candidates', () => {
  const env: NodeJS.ProcessEnv = { NODE_ENV: 'test', GOOGLE_GENERATIVE_AI_API_KEY: 'test-google', GROQ_API_KEY: 'test-groq', OPENROUTER_API_KEY: 'test-router', OPENROUTER_MODEL: 'some/free:model' };
  it('uses the measured order and requires keys and an explicit OpenRouter model', () => {
    expect(defaultCandidates(env).map((c) => c.id)).toEqual([
      'google:gemini-3.5-flash-lite', 'google:gemini-3.1-flash-lite', 'groq:openai/gpt-oss-120b',
      'groq:qwen/qwen3.8-27b', 'groq:openai/gpt-oss-20b', 'openrouter:some/free:model',
    ]);
    expect(defaultCandidates({ NODE_ENV: 'test' })).toEqual([]);
    expect(defaultCandidates({ NODE_ENV: 'test', OPENROUTER_API_KEY: 'test' })).toEqual([]);
    expect(defaultCandidates({ NODE_ENV: 'test', OPENROUTER_MODEL: 'model' })).toEqual([]);
    expect(defaultCandidates({ ...env, GENIE_MODELS: '  ' }).map((c) => c.id)).toEqual(defaultCandidates(env).map((c) => c.id));
  });
  it('overrides the order, keeps colons inside model ids and skips missing keys', () => {
    expect(defaultCandidates({ ...env, GOOGLE_GENERATIVE_AI_API_KEY: '', GENIE_MODELS: ' groq:openai/gpt-oss-20b, google:gemini-3.1-flash-lite,openrouter:other/free:latest ' }).map((c) => c.id))
      .toEqual(['groq:openai/gpt-oss-20b', 'openrouter:other/free:latest']);
    expect(() => defaultCandidates({ ...env, GENIE_MODELS: 'typo:model' })).toThrow(/GENIE_MODELS/);
  });
  it('sets model-specific Groq reasoning defaults in both the default and overridden order', () => {
    const configured = defaultCandidates(env);
    expect(configured.map(({ id, providerOptions }) => [id, providerOptions])).toEqual([
      ['google:gemini-3.5-flash-lite', undefined], ['google:gemini-3.1-flash-lite', undefined],
      ['groq:openai/gpt-oss-120b', { groq: { reasoningEffort: 'low' } }],
      ['groq:qwen/qwen3.8-27b', { groq: { reasoningEffort: 'none' } }],
      ['groq:openai/gpt-oss-20b', { groq: { reasoningEffort: 'low' } }],
      ['openrouter:some/free:model', undefined],
    ]);
    expect(defaultCandidates({ ...env, GENIE_MODELS: 'groq:qwen/another,groq:openai/gpt-oss-another,groq:other' })
      .map(({ providerOptions }) => providerOptions)).toEqual([
      { groq: { reasoningEffort: 'none' } }, { groq: { reasoningEffort: 'low' } }, undefined,
    ]);
  });
});
