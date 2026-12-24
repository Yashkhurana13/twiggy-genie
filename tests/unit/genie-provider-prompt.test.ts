import { describe, expect, it } from 'vitest';
import { assertProviderPrompt, scriptedModel, type ModelCall } from '../helpers/genie-model';
const user: ModelCall['prompt'][number] = { role: 'user', content: [{ type: 'text', text: 'Food please' }] };
const call: ModelCall['prompt'][number] = { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'cart', toolName: 'view_cart', input: {} }] };
const result: ModelCall['prompt'][number] = { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'cart', toolName: 'view_cart', output: { type: 'text', value: 'Empty cart' } }] };

describe('scripted provider prompt contract', () => {
  it('accepts a user followed by a paired current-state call and result', () => {
    expect(() => assertProviderPrompt([user, call, result])).not.toThrow();
  });
  it.each([
    [call, result, user],
    [user, { role: 'assistant', content: [{ type: 'text', text: 'Hello' }] }, call, result],
    [user, result],
    [user, call],
  ] satisfies ModelCall['prompt'][])('rejects invalid prompts instead of silently answering', async (...prompt) => {
    const fake = scriptedModel([{ text: 'Should never be returned.' }]);
    await expect(fake.model.doStream({ prompt })).rejects.toThrow();
  });
});
