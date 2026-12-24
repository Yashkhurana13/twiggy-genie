import { MockLanguageModelV4 } from 'ai/test';
import type { Candidate } from '@/genie/model-router';

type Model = Candidate['model'];
export type ModelCall = Parameters<Model['doStream']>[0];
type Part = Awaited<ReturnType<Model['doStream']>>['stream'] extends ReadableStream<infer P> ? P : never;
export type ScriptStep = { text?: string; calls?: { name: string; input: Record<string, unknown> }[]; fail?: Error; waitForAbort?: boolean; usage?: { inputTokens?: number; outputTokens?: number } | null; warnings?: Extract<Part, { type: 'stream-start' }>['warnings'] };
/** Gemini requires function calls after user/function turns and matched results. */
export function assertProviderPrompt(prompt: ModelCall['prompt']): void {
  const messages = prompt.filter(message => message.role !== 'system');
  if (messages[0]?.role !== 'user') throw new Error('Provider prompt must start with a user message.');
  const calls = new Map<string, string>();
  for (const [index, message] of messages.entries()) {
    if (typeof message.content === 'string') continue;
    for (const part of message.content) {
      if (part.type === 'tool-call') {
        const previous = messages[index - 1]?.role;
        if (previous !== 'user' && previous !== 'tool') throw new Error('A function call must follow a user or tool turn.');
        if (calls.has(part.toolCallId)) throw new Error('Duplicate function call id.');
        calls.set(part.toolCallId, part.toolName);
      }
      if (part.type === 'tool-result') {
        if (calls.get(part.toolCallId) !== part.toolName) throw new Error('A function result must have its matching call.');
        calls.delete(part.toolCallId);
      }
    }
  }
  if (calls.size) throw new Error('A function call is missing its result.');
}
export function scriptedModel(steps: (ScriptStep | ((call: ModelCall) => ScriptStep))[]) {
  const inputs: ModelCall[] = [];
  let aborted = false;
  const model = new MockLanguageModelV4({ doStream: async input => {
    inputs.push(input);
    assertProviderPrompt(input.prompt);
    const step = steps.shift() ?? { text: 'Choose a dish to continue.' };
    const result = typeof step === 'function' ? step(input) : step;
    if (result.fail) throw result.fail;
    return { stream: new ReadableStream<Part>({
      start(controller) {
        controller.enqueue({ type: 'stream-start', warnings: result.warnings ?? [] });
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
        const usage = result.usage === undefined ? { inputTokens: 1, outputTokens: 1 } : result.usage;
        controller.enqueue({ type: 'finish', finishReason: { unified: result.calls?.length ? 'tool-calls' : 'stop', raw: undefined }, usage: { inputTokens: { total: usage?.inputTokens, noCache: undefined, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: usage?.outputTokens, text: undefined, reasoning: undefined } } });
        controller.close();
      },
    }) };
  } });
  return { model, inputs, get aborted() { return aborted; } };
}
