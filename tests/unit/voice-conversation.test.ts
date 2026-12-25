import { afterEach, expect, it, vi } from 'vitest';
import { db } from '@/db/client';
import { freshConversation, modelMessages, readConversation, saveConversation, visibleConversation } from '@/genie/conversation';
import { cart } from '../components/fixtures';

afterEach(() => vi.restoreAllMocks());

it.each([{}, { speech: 'Saved voice reply.' }])('reads legacy and voice-enabled known_facts: %j', async facts => {
  vi.spyOn(db, 'select').mockReturnValue({ from: () => ({ where: async () => [{
    known_facts: facts, messages: [], order_rules: { diets: [], allergens: [], maxTotal: null }, reply_language: 'english', options: [], clarify_streak: 0, pending_confirmation: null,
  }] }) } as unknown as ReturnType<typeof db.select>);
  const state = await readConversation('caller');
  expect(state.speech).toBe('speech' in facts ? facts.speech : '');
});

it('writes speech in known_facts without exposing it through GET or model messages', async () => {
  let saved: unknown;
  vi.spyOn(db, 'update').mockReturnValue({ set: (value: unknown) => { saved = value; return { where: () => ({ returning: async () => [{ userId: 'caller' }] }) }; } } as unknown as ReturnType<typeof db.update>);
  const state = { ...freshConversation(), speech: 'Private saved speech.' };
  await saveConversation('caller', 'owner', state);
  expect(saved).toMatchObject({ known_facts: { speech: 'Private saved speech.' } });
  expect(JSON.stringify(visibleConversation(state, cart))).not.toContain('Private saved speech.');
  expect(JSON.stringify(modelMessages(state))).not.toContain('Private saved speech.');
  expect(freshConversation().speech).toBe('');
});
