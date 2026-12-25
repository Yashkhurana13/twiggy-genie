export type VoiceEnvironment = {
  signal?: AbortSignal;
  env?: Partial<NodeJS.ProcessEnv>;
  fetch?: typeof globalThis.fetch;
  now?: () => number;
};

const resting = new Map<string, number>();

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
  console.warn({ provider, model, status });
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

export function checkResponse(response: Response): void {
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    throw new ProviderError(response.status, response.headers.get('retry-after'));
  }
}
