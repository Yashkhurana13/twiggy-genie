import { errorFields, log, modelFields } from '@/lib/log';
import { APICallError, type LanguageModel } from 'ai';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createGroq } from '@ai-sdk/groq';
import { createOpenRouter } from '@openrouter/ai-sdk-provider';

type Model = Extract<LanguageModel, { specificationVersion: 'v4' }>;
type Call = Parameters<Model['doGenerate']>[0];
type StreamResult = Awaited<ReturnType<Model['doStream']>>;
type Part = StreamResult['stream'] extends ReadableStream<infer P> ? P : never;

/** A keyed SDK v4 model with per-call defaults; explicit same-model options can override them. */
export type Candidate = { id: string; model: Model; providerOptions?: Call['providerOptions'] };

export class AllModelsBusy extends Error {
  constructor() { super('All models are busy. Use Basic mode.'); this.name = 'AllModelsBusy'; }
}

class ModelTimeout extends Error {
  constructor() { super('Model timed out.'); this.name = 'TimeoutError'; }
}

function resetTime(value: unknown, time: number, absolute = false): number | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const text = String(value).trim();
  if (/^\d+(?:\.\d+)?$/.test(text)) {
    const number = Number(text);
    const reset = absolute && number >= 1e9 ? number * (number < 1e12 ? 1000 : 1) : time + number * 1000;
    return Number.isFinite(reset) ? Math.max(time, reset) : null;
  }
  const duration = text.replace(/\s+/g, '');
  if (/^(?:\d+(?:\.\d+)?(?:ms|[dhms]))+$/i.test(duration)) {
    const units: Record<string, number> = { d: 86_400_000, h: 3_600_000, m: 60_000, s: 1000, ms: 1 };
    return time + [...duration.matchAll(/(\d+(?:\.\d+)?)(ms|[dhms])/gi)]
      .reduce((sum, [, number, unit]) => sum + Number(number) * units[unit.toLowerCase()], 0);
  }
  const date = Date.parse(text);
  return Number.isFinite(date) ? Math.max(time, date) : null;
}

function bodyReset(value: unknown, time: number, depth = 0): number | null {
  if (!value || typeof value !== 'object' || depth > 6) return null;
  for (const [key, item] of Object.entries(value)) {
    const field = key.replaceAll('_', '').toLowerCase();
    if (['reset', 'resetat', 'resettime', 'retryafter', 'retrydelay'].includes(field)) {
      const reset = resetTime(item, time, field.startsWith('reset'));
      if (reset !== null) return reset;
    }
    const reset = bodyReset(item, time, depth + 1);
    if (reset !== null) return reset;
  }
  return null;
}

function restUntil(error: unknown, time: number): number {
  if (error instanceof Error && error.name === 'TimeoutError') return time + 30_000;
  const api = APICallError.isInstance(error) ? error : undefined;
  const headers = Object.fromEntries(Object.entries(api?.responseHeaders ?? {}).map(([key, value]) => [key.toLowerCase(), value]));
  const retry = resetTime(headers['retry-after'], time);
  let data = '';
  try { data = JSON.stringify(api?.data) ?? ''; } catch { /* Provider error metadata can contain cycles. */ }
  const daily = api?.statusCode === 429 && /daily|per[\s_-]*day|\b[rt]pd\b/i.test(
    `${api.message} ${api.responseBody ?? ''} ${data}`,
  );
  if (daily) {
    for (const key of ['x-ratelimit-reset-requests', 'x-ratelimit-reset-tokens', 'x-ratelimit-reset', 'ratelimit-reset']) {
      const reset = resetTime(headers[key], time, true);
      if (reset !== null) return reset;
    }
    let body: unknown;
    try { body = JSON.parse(api.responseBody ?? 'null'); } catch { /* Some providers return plain text. */ }
    return bodyReset(api.data, time) ?? bodyReset(body, time) ?? retry ?? time + 1_800_000;
  }
  if (retry !== null) return retry;
  if ([401, 403, 404].includes(api?.statusCode ?? 0)) return time + 600_000;
  if ([502, 503, 504].includes(api?.statusCode ?? 0)) return time + 15_000;
  return time + ([400, 413, 422].includes(api?.statusCode ?? 0) ? 0 : 60_000);
}

function hasOutput(part: Part | Awaited<ReturnType<Model['doGenerate']>>['content'][number]): boolean {
  if (part.type === 'text') return Boolean(part.text.trim());
  if (part.type === 'text-delta') return Boolean(part.delta.trim());
  return ['tool-input-start', 'tool-call', 'tool-result', 'tool-approval-request', 'file'].includes(part.type);
}

async function deadline<T>(work: (signal: AbortSignal) => PromiseLike<T>, parent: AbortSignal | undefined, waitMs: number): Promise<T> {
  parent?.throwIfAborted();
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const stopped = new Promise<never>((_, reject) => {
    onAbort = () => { reject(parent!.reason); controller.abort(parent!.reason); };
    parent?.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(() => {
      const error = new ModelTimeout();
      reject(error);
      controller.abort(error);
    }, waitMs);
  });
  try { return await Promise.race([work(controller.signal), stopped]); }
  finally {
    clearTimeout(timer);
    if (onAbort) parent?.removeEventListener('abort', onAbort);
  }
}

function portableCall(options: Call, model: Model, changed: boolean): Call {
  const namespace = model.provider.split('.')[0];
  const clean = <T extends { providerOptions?: Call['providerOptions'] }>(value: T): T => {
    const { providerOptions, ...rest } = value;
    const own = changed ? {} : Object.fromEntries(Object.entries(providerOptions ?? {}).filter(([key]) => key === namespace));
    return { ...rest, ...(Object.keys(own).length ? { providerOptions: own } : {}) } as T;
  };
  return {
    ...clean(options),
    prompt: options.prompt.map((message) => ({
      ...clean(message),
      content: typeof message.content === 'string' ? message.content : message.content.map((part) => {
        if (part.type !== 'tool-result') return clean(part);
        const output = part.output;
        return { ...clean(part), output: output.type === 'content' ? { ...output, value: output.value.map(clean) } : clean(output) };
      }),
    })) as Call['prompt'],
  };
}

async function prepareStream(model: Model, options: Call, parent: AbortSignal | undefined, failed: (error: unknown) => void): Promise<StreamResult> {
  const result = await model.doStream(options);
  const reader = result.stream.getReader();
  const buffered: Part[] = [];
  const cancel = (reason?: unknown) => { void reader.cancel(reason).catch(() => {}); };
  const onAbort = () => cancel(parent?.reason ?? options.abortSignal?.reason);
  options.abortSignal?.addEventListener('abort', onAbort, { once: true });
  parent?.addEventListener('abort', onAbort, { once: true });
  const cleanup = () => {
    options.abortSignal?.removeEventListener('abort', onAbort);
    parent?.removeEventListener('abort', onAbort);
  };
  try {
    for (;;) {
      const part = await reader.read();
      options.abortSignal?.throwIfAborted();
      if (part.done) throw new Error('Empty model response.');
      if (part.value.type === 'error') throw part.value.error;
      buffered.push(part.value);
      if (hasOutput(part.value)) break;
      if (part.value.type === 'finish') throw new Error('Empty model response.');
    }
  } catch (error) { cleanup(); cancel(error); throw error; }

  // Once these parts leave the router, replaying a different model could repeat a tool call.
  return { ...result, stream: new ReadableStream<Part>({
    async pull(controller) {
      try {
        parent?.throwIfAborted();
        if (buffered.length) { controller.enqueue(buffered.shift()!); return; }
        const part = await reader.read();
        parent?.throwIfAborted();
        if (part.done) { cleanup(); controller.close(); return; }
        if (part.value.type === 'error') throw part.value.error;
        controller.enqueue(part.value);
      } catch (error) {
        if (!parent?.aborted) failed(error);
        cleanup(); cancel(error); controller.error(error);
      }
    },
    cancel(reason) { cleanup(); cancel(reason); },
  }) };
}

export function createRouter(candidates: Candidate[], now: () => number = Date.now): Model & { lastUsed(): string | null } {
  const models = candidates.map((candidate) => ({ ...candidate, readyAt: 0 }));
  let lastUsed: string | null = null;
  async function run<T>(options: Call, invoke: (model: Model, input: Call, failed: (error: unknown) => void) => PromiseLike<T>): Promise<T> {
    options.abortSignal?.throwIfAborted();
    const origin = lastUsed ?? models[0]?.id;
    for (const [index, candidate] of models.entries()) {
      if (candidate.readyAt > now()) continue;
      const input = portableCall(options, candidate.model, origin !== candidate.id);
      for (const [provider, defaults] of Object.entries(candidate.providerOptions ?? {})) {
        input.providerOptions = { ...input.providerOptions, [provider]: { ...defaults, ...input.providerOptions?.[provider] } };
      }
      const failed = (error: unknown) => {
        log('warn', 'model.error', { ...modelFields(candidate.id), ...errorFields(error), ...(APICallError.isInstance(error) && error.statusCode ? { status: error.statusCode } : {}) });
        candidate.readyAt = restUntil(error, now());
      };
      try {
        const result = await deadline((signal) => invoke(candidate.model, { ...input, abortSignal: signal }, failed), options.abortSignal, index === 0 ? 7000 : 10_000);
        lastUsed = candidate.id;
        return result;
      } catch (error) {
        options.abortSignal?.throwIfAborted();
        failed(error);
      }
    }
    throw new AllModelsBusy();
  }
  return {
    specificationVersion: 'v4', provider: 'genie.router', modelId: 'genie-router', supportedUrls: {},
    doGenerate: (options) => run(options, async (model, input) => {
      const result = await model.doGenerate(input);
      if (!result.content.some(hasOutput)) throw new Error('Empty model response.');
      return result;
    }),
    doStream: (options) => run(options, (model, input, failed) => prepareStream(model, input, options.abortSignal, failed)),
    lastUsed: () => lastUsed,
  };
}

/** Keys are read only from the supplied environment; constructing a model makes no requests. */
export function defaultCandidates(env: NodeJS.ProcessEnv): Candidate[] {
  const configured = !env.GENIE_MODELS?.trim() ? [
    'google:gemini-3.5-flash-lite', 'google:gemini-3.1-flash-lite',
    'groq:openai/gpt-oss-120b', 'groq:qwen/qwen3.8-27b', 'groq:openai/gpt-oss-20b',
    ...(env.OPENROUTER_MODEL?.trim() ? [`openrouter:${env.OPENROUTER_MODEL.trim()}`] : []),
  ] : env.GENIE_MODELS.split(',').map((entry) => entry.trim()).filter(Boolean);
  return configured.flatMap((id): Candidate[] => {
    const colon = id.indexOf(':');
    const provider = id.slice(0, colon);
    const name = id.slice(colon + 1);
    if (colon < 1 || !name || !['google', 'gemini', 'groq', 'openrouter'].includes(provider)) {
      throw new Error('GENIE_MODELS must contain comma-separated provider:model entries.');
    }
    if ((provider === 'google' || provider === 'gemini') && env.GOOGLE_GENERATIVE_AI_API_KEY?.trim()) {
      return [{ id, model: createGoogleGenerativeAI({ apiKey: env.GOOGLE_GENERATIVE_AI_API_KEY }).languageModel(name) }];
    }
    if (provider === 'groq' && env.GROQ_API_KEY?.trim()) {
      const reasoningEffort = name.startsWith('openai/gpt-oss-') ? 'low' : name.startsWith('qwen/') ? 'none' : undefined;
      return [{ id, model: createGroq({ apiKey: env.GROQ_API_KEY }).languageModel(name),
        ...(reasoningEffort ? { providerOptions: { groq: { reasoningEffort } } } : {}),
      }];
    }
    if (provider === 'openrouter' && env.OPENROUTER_API_KEY?.trim() && env.OPENROUTER_MODEL?.trim()) {
      return [{ id, model: createOpenRouter({ apiKey: env.OPENROUTER_API_KEY }).chat(name) }];
    }
    return [];
  });
}
