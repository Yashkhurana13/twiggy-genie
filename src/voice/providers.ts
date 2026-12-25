import { errorFields, log, modelFields } from '@/lib/log';
import { AppError } from '@/core/errors';

export type VoiceEnvironment = {
  signal?: AbortSignal;
  env?: Partial<NodeJS.ProcessEnv>;
  fetch?: typeof globalThis.fetch;
  now?: () => number;
};

const resting = new Map<string, number>();

export class RecordingTooLong extends AppError {
  constructor(public duration: number) { super('INVALID_INPUT', 'The recording is too long.', 'Keep each message under 20 seconds.'); }
}

export class ProviderError extends Error {
  constructor(public status: number, public retryAfter: string | null = null) { super('Voice provider failed.'); }
}

export function available(model: string, now: () => number): boolean {
  return (resting.get(model) ?? 0) <= now();
}

export function failed(provider: string, model: string, error: unknown, now: () => number): void {
  const status = error instanceof ProviderError ? error.status : null;
  const time = now();
  if (status === 429) {
    const retry = (error as ProviderError).retryAfter?.trim();
    const until = retry && /^\d+(?:\.\d+)?$/.test(retry) ? time + Number(retry) * 1000 : Date.parse(retry ?? '');
    resting.set(model, Number.isFinite(until) ? Math.max(time, until) : time + 60_000);
  } else if (status === null || status >= 500) resting.set(model, time + 15_000);
  log('warn', 'voice.error', { ...modelFields(`${provider}:${model}`), ...(status === null ? errorFields(error) : { status }) });
}

/** Race the whole attempt, including body reads, even when a transport ignores abort. */
export function attempt(parent: AbortSignal | undefined, milliseconds: number) {
  parent?.throwIfAborted();
  const controller = new AbortController();
  let rejectStop!: (reason: unknown) => void;
  const stopped = new Promise<never>((_, reject) => { rejectStop = reject; });
  const abort = (reason: unknown = new DOMException('Aborted', 'AbortError')) => { controller.abort(reason); rejectStop(reason); };
  const onAbort = () => abort(parent!.reason);
  parent?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => abort(new DOMException('Voice provider timed out.', 'TimeoutError')), milliseconds);
  return {
    signal: controller.signal,
    abort,
    firstAudio: () => clearTimeout(timer),
    close() { clearTimeout(timer); parent?.removeEventListener('abort', onAbort); },
    async run<T>(work: () => PromiseLike<T>): Promise<T> {
      controller.signal.throwIfAborted();
      const result = await Promise.race([work(), stopped]);
      controller.signal.throwIfAborted();
      return result;
    },
  };
}

/** Only Gemini supplies quota details in its body; never retain or log that payload. */
export async function checkResponse(response: Response, request?: ReturnType<typeof attempt>): Promise<void> {
  if (response.ok) return;
  let retryAfter = response.headers.get('retry-after');
  if (response.status === 429 && request && response.body) {
    const reader = response.body.getReader();
    const cancel = () => { void reader.cancel().catch(() => {}); };
    request.signal.addEventListener('abort', cancel, { once: true });
    try {
      const body = await request.run(async () => {
        const chunks: Uint8Array[] = []; let size = 0;
        for (;;) {
          const part = await reader.read();
          if (part.done) break;
          size += part.value.byteLength;
          if (size >= 16 * 1024) throw new Error('Quota response too large.');
          chunks.push(part.value);
        }
        return JSON.parse(Buffer.concat(chunks).toString('utf8'));
      });
      const details: unknown = body?.error?.details;
      if (Array.isArray(details)) {
        let daily = false;
        for (const detail of details) {
          if (!detail || typeof detail['@type'] !== 'string') continue;
          if (detail['@type'].endsWith('RetryInfo') && typeof detail.retryDelay === 'string' && /^\d+(?:\.\d+)?s$/.test(detail.retryDelay)) {
            const seconds = Number(detail.retryDelay.slice(0, -1));
            if (Number.isFinite(seconds)) retryAfter = String(seconds);
          }
          if (detail['@type'].endsWith('QuotaFailure') && Array.isArray(detail.violations)) {
            daily ||= detail.violations.some((v: { quotaId?: unknown } | null) => typeof v?.quotaId === 'string' && v.quotaId.includes('PerDay'));
          }
        }
        if (daily) retryAfter = '3600';
      }
    } catch { /* Unreadable, oversized or timed-out bodies retain the existing retry rule. */ }
    finally { request.signal.removeEventListener('abort', cancel); cancel(); }
  } else {
    void response.body?.cancel().catch(() => {});
  }
  throw new ProviderError(response.status, retryAfter);
}
