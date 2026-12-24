import { MockLanguageModelV4 } from 'ai/test';
import type { Candidate } from '@/genie/model-router';

type Model = Candidate['model'];
export type ModelCall = Parameters<Model['doStream']>[0];
type Part = Awaited<ReturnType<Model['doStream']>>['stream'] extends ReadableStream<infer P> ? P : never;
export type ScriptStep = { text?: string; calls?: { name: string; input: Record<string, unknown> }[]; fail?: Error; waitForAbort?: boolean };
export function scriptedModel(steps: (ScriptStep | ((call: ModelCall) => ScriptStep))[]) {
  const inputs: ModelCall[] = [];
  let aborted = false;
  const model = new MockLanguageModelV4({ doStream: async input => {
    inputs.push(input);
    const step = steps.shift() ?? { text: 'Choose a dish to continue.' };
    const result = typeof step === 'function' ? step(input) : step;
    if (result.fail) throw result.fail;
    return { stream: new ReadableStream<Part>({
      start(controller) {
        if (result.waitForAbort) {
          const abort = () => { aborted = true; controller.error(input.abortSignal?.reason ?? new Error('Aborted')); };
          if (input.abortSignal?.aborted) abort(); else input.abortSignal?.addEventListener('abort', abort, { once: true });
          return;
        }
        if (result.text) {
          controller.enqueue({ type: 'text-start', id: 'reply' });
          for (const delta of result.text.match(/.{1,7}/gs) ?? []) controller.enqueue({ type: 'text-delta', id: 'reply', delta });
          controller.enqueue({ type: 'text-end', id: 'reply' });
        }
        for (const [i, call] of (result.calls ?? []).entries()) controller.enqueue({ type: 'tool-call', toolCallId: `call-${inputs.length}-${i}`, toolName: call.name, input: JSON.stringify(call.input) });
        controller.enqueue({ type: 'finish', finishReason: { unified: result.calls?.length ? 'tool-calls' : 'stop', raw: undefined }, usage: { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } } });
        controller.close();
      },
    }) };
  } });
  return { model, inputs, get aborted() { return aborted; } };
}
