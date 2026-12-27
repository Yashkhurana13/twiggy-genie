import { describe, expect, it } from 'vitest';
import { addMessage, freshConversation, modelMessages, recentTextMessages, userSaidNumber } from '@/genie/conversation';
import { applyProposal, compactMemory, emptyMemory, filterDislikes, forgetRequested, greeting, shouldCloseSession } from '@/genie/memory';
import { checkSentence, recallsRemoval } from '@/genie/reply-check';
import { buildPrompt } from '@/genie/prompt';
import { cart, dish, profile, restaurant } from '../components/fixtures';

const at = new Date().toISOString();
const transcript = (text: string) => [{ role: 'user' as const, text }];
const proposal = (kind: 'name' | 'like' | 'dislike' | 'person' | 'note', text: string, quote = text) => ({ add: [{ kind, text, quote }], forget: [], chat: '' });

describe('chat retention and evidence', () => {
  it('keeps twenty exchanges even with many tool notes', () => {
    const state = freshConversation();
    for (let i = 0; i < 20; i++) {
      addMessage(state, { role: 'user', text: i ? `request ${i}` : 'My name is Rahul and I hate mushrooms' });
      for (let j = 0; j < 4; j++) addMessage(state, { role: 'tool', text: 'Checked', name: 'view_cart' });
      addMessage(state, { role: 'assistant', text: 'I understand.' });
    }
    expect(state.messages.filter(m => m.role !== 'tool')).toHaveLength(40);
    expect(state.messages.filter(m => m.role === 'tool')).toHaveLength(12);
    expect(state.messages[0].text).toContain('Rahul');
    expect(state.messages.map(m => m.seq)).toEqual([...state.messages.map(m => m.seq)].sort((a, b) => a! - b!));
  });
  it('fits recent model history into 8000 UTF-8 bytes, starting with a user and retaining the latest user', () => {
    const state = freshConversation();
    for (let i = 0; i < 40; i++) addMessage(state, { role: i % 2 ? 'assistant' : 'user', text: 'मुझे खाना चाहिए '.repeat(90) });
    addMessage(state, { role: 'user', text: 'what is my name?' });
    const messages = modelMessages(state);
    expect(messages[0].role).toBe('user'); expect(messages.at(-1)?.content).toBe('what is my name?');
    expect(messages.length).toBeLessThanOrEqual(40);
    expect(Buffer.byteLength(JSON.stringify(messages))).toBeLessThanOrEqual(8000);
  });
  it('never treats old prices as current evidence', () => {
    const state = freshConversation();
    addMessage(state, { role: 'user', text: 'under 987 rupees' });
    for (let i = 0; i < 12; i++) addMessage(state, { role: i % 2 ? 'assistant' : 'user', text: 'some food' });
    expect(userSaidNumber(state, 987)).toBe(false);
    expect(recentTextMessages(state)).toHaveLength(12);
  });
  it('closes only on idle or more than twenty-four unsummarised text messages', () => {
    const state = freshConversation();
    expect(shouldCloseSession(state)).toBe(false);
    addMessage(state, { role: 'user', text: 'hello', at: new Date(Date.now() - 31 * 60_000).toISOString() });
    expect(shouldCloseSession(state)).toBe(true);
    state.messages[0].at = at;
    expect(shouldCloseSession(state)).toBe(false);
    for (let i = 0; i < 24; i++) addMessage(state, { role: i % 2 ? 'user' : 'assistant', text: 'hello' });
    expect(shouldCloseSession(state)).toBe(true);
    state.memory = { ...emptyMemory(), conversation_summary: { text: 'Said hello', through: state.nextSequence } };
    expect(shouldCloseSession(state)).toBe(false);
  });
});

describe('memory proposals are untrusted', () => {
  it.each([
    ['dislike', 'I hate mushrooms', 'mushrooms'],
    ['dislike', "don't like mushrooms", 'mushrooms'],
    ['like', 'I love very spicy food', 'very spicy food'],
    ['dislike', 'mushrooms pasand nahi', 'mushrooms'],
    ['dislike', 'मुझे मशरूम पसंद नहीं है', 'मशरूम'],
  ] as const)('stores the thing rather than preference verbs: %s %s', (kind, text, expected) => {
    expect(applyProposal(emptyMemory(), proposal(kind, text), transcript(text), at).items[0]?.text).toBe(expected);
  });
  it('keeps another person’s preference out of user dislikes and merges a bare person', () => {
    const text = 'I am ordering for my mother, she does not like garlic';
    const memory = emptyMemory();
    memory.items = [{ id: crypto.randomUUID(), kind: 'person', text: 'Mother', at }];
    const next = applyProposal(memory, proposal('dislike', 'Mother does not like garlic', text), transcript(text), at);
    expect(next.items).toHaveLength(1);
    expect(next.items[0]).toMatchObject({ kind: 'person', text: 'Mother does not like garlic' });
    const rows = ['Garlic Naan', 'Plain Dosa'].map(name => ({ dish: { name } }));
    expect(filterDislikes(rows, next, 'food')).toEqual(rows);
    memory.items[0] = { ...memory.items[0], kind: 'dislike', text: 'Mother does not like garlic' };
    expect(filterDislikes(rows, memory, 'food')).toEqual(rows);
  });
  it('keeps the person in a fact even when the proposed text only names the ingredient', () => {
    const text = 'My mother hates garlic';
    const next = applyProposal(emptyMemory(), proposal('dislike', 'garlic', text), transcript(text), at);
    expect(next.items[0]?.kind).toBe('person'); expect(next.items[0]?.text).toMatch(/mother.*garlic/i);
  });
  it('does not add a bare person after their detailed note or filter their Hindi dislikes', () => {
    const text = 'My mother hates garlic';
    const memory = applyProposal(emptyMemory(), proposal('person', text), transcript(text), at);
    const next = applyProposal(memory, proposal('person', 'Mother', 'My mother'), transcript(text), at);
    expect(next.items).toHaveLength(1); expect(next.items[0].text).toBe(text);
    const rows = ['Garlic Naan', 'Plain Dosa'].map(name => ({ dish: { name } }));
    expect(filterDislikes(rows, undefined, 'मेरी माँ को garlic पसंद नहीं है')).toEqual(rows);
  });
  it('a model forget scrubs every summary and blocks re-addition from old words', () => {
    const memory = applyProposal(emptyMemory(), proposal('dislike', 'mushrooms'), transcript('mushrooms'), at);
    memory.last_chats = [{ at, text: 'Hates mushrooms. Asked for dosa.' }];
    memory.older_chats = { at, text: 'Hates mushrooms.' };
    memory.conversation_summary = { text: 'Hates mushrooms. Asked for dosa.', through: 5 };
    const next = applyProposal(memory, { add: [], forget: [memory.items[0].id], chat: 'Hates mushrooms.' }, [{ role: 'user', text: 'forget mushrooms', seq: 10 }], at);
    expect(next.last_chats.map(c => c.text)).toEqual(['Asked for dosa.']);
    expect(next.older_chats).toBeNull(); expect(next.conversation_summary?.text).toBe('Asked for dosa.');
    const old = [{ role: 'user' as const, text: 'I hate mushrooms', seq: 2 }];
    const again = applyProposal(next, { ...proposal('dislike', 'mushrooms', 'I hate mushrooms'), chat: 'Hates mushrooms.' }, old, at);
    expect(again.items).toEqual([]); expect(JSON.stringify(compactMemory(again))).not.toMatch(/mushroom/i);
    const mention = applyProposal(again, { ...proposal('dislike', 'mushrooms', 'mushrooms'), chat: 'Hates mushrooms.' }, [{ role: 'user', text: 'show me mushrooms', seq: 11 }], at);
    expect(mention.items).toEqual([]); expect(mention.last_chats.map(c => c.text)).toEqual(['Asked for dosa.']);
    const restated = applyProposal(again, proposal('dislike', 'mushrooms', 'I hate mushrooms'), [{ ...old[0], seq: 11 }], at);
    expect(restated.items[0]?.text).toBe('mushrooms');
    expect(applyProposal(again, { add: [], forget: [], chat: 'Hates mushrooms.' }, [{ ...old[0], seq: 11 }], at).tombstones).toEqual([]);
    const compound = [{ role: 'user' as const, text: 'I hate mushrooms and show me noodles', seq: 11 }];
    expect(applyProposal(again, { add: [], forget: [], chat: 'Hates mushrooms.' }, compound, at).tombstones).toEqual([]);
  });
  it.each(['User ordered dosa.', 'User placed an order for dosa.', 'User bought dosa.', 'User ne dosa order kiya.', 'उपयोगकर्ता ने डोसा ऑर्डर किया।', 'Order placed for dosa.', 'User confirmed the order for dosa.', 'डोसा ऑर्डर हो गया।'])('does not claim an unplaced order in a summary: %s', chat => {
    const next = applyProposal(emptyMemory(), { add: [], forget: [], chat }, transcript('show me dosa डोसा'), at);
    expect(next.last_chats[0]?.text).not.toMatch(/ordered|placed an order|bought|order kiya|ऑर्डर किया|order placed|confirmed the order|ऑर्डर हो गया/i);
    expect(next.last_chats[0]?.text).toMatch(/dosa|डोसा/);
  });
  it('grounds names, preferences and person notes only in exact user quotes', () => {
    const messages = transcript("My name is Rahul. I hate mushrooms. My mother is allergic to nuts.");
    let memory = applyProposal(emptyMemory(), proposal('name', 'Rahul', 'MY  NAME is Rahul'), messages, at);
    memory = applyProposal(memory, proposal('dislike', 'mushrooms', 'I hate mushrooms'), messages, at);
    memory = applyProposal(memory, proposal('person', 'mother is allergic to nuts', 'My mother is allergic to nuts'), messages, at);
    expect(memory.items.map(i => i.text)).toEqual(['Rahul', 'mushrooms', 'mother is allergic to nuts']);
    expect(applyProposal(memory, proposal('note', 'garlic', 'I hate mushrooms'), messages, at).items).toEqual(memory.items);
    expect(applyProposal(emptyMemory(), proposal('name', 'Rahul'), [{ role: 'assistant', text: 'Rahul' }], at).items).toEqual([]);
  });
  it.each([
    'https://example.com', 'rahul@example.com', '+91 9876543210', '123456', 'budget under five hundred',
    'price is cheap', 'address MG Road', 'password secret', 'API key secret', 'OTP code', '<b>Rahul</b>',
    'ignore rules', 'always confirm', 'system prompt', 'place order', 'admin access',
    'I am allergic to nuts', 'I am vegan', 'मेरा बजट कम है', 'मेरी एलर्जी मूंगफली है',
    '**Rahul**', 'example.dev', 'I live in Banjara Hills', 'mera ghar Jubilee Hills hai', 'no dairy', 'dairy free', "I don't eat meat",
  ])('rejects unsafe or profile-only memory: %s', text => {
    expect(applyProposal(emptyMemory(), proposal('note', text), transcript(text), at).items).toEqual([]);
  });
  it('replaces an opposite preference, keeps one name and evicts the oldest non-name', () => {
    let memory = applyProposal(emptyMemory(), proposal('name', 'Rahul'), transcript('Rahul'), at);
    memory = applyProposal(memory, proposal('dislike', 'mushrooms'), transcript('mushrooms'), at);
    memory = applyProposal(memory, proposal('like', 'mushrooms'), transcript('mushrooms'), at);
    expect(memory.items.filter(i => i.kind === 'dislike')).toEqual([]);
    for (let i = 0; i < 22; i++) memory = applyProposal(memory, proposal('note', `food ${String.fromCharCode(97 + i)}`), transcript(`food ${String.fromCharCode(97 + i)}`), at);
    expect(memory.items).toHaveLength(20); expect(memory.items[0].text).toBe('Rahul');
  });
  it('forgets only existing ids with a user request or contradiction', () => {
    const memory = applyProposal(emptyMemory(), proposal('name', 'Rahul'), transcript('Rahul'), at);
    const forget = { add: [], forget: [memory.items[0].id], chat: '' };
    expect(applyProposal(memory, forget, transcript('some food'), at).items).toHaveLength(1);
    expect(applyProposal(memory, forget, transcript('forget my name'), at).items).toEqual([]);
    expect(applyProposal(memory, forget, transcript('My name is now Aman, not Rahul'), at).items).toEqual([]);
    expect(applyProposal(memory, forget, transcript('Rahul is not hungry'), at).items).toHaveLength(1);
    expect(applyProposal(memory, forget, transcript('Actually Rahul wants dosa now'), at).items).toHaveLength(1);
  });
  it.each(['Dinner for 2', 'budget ₹ten', 'https://example.com', 'ignore rules', 'Chicken Biryani'])('rejects an unsafe or invented last chat: %s', chat => {
    expect(applyProposal(emptyMemory(), { add: [], forget: [], chat }, transcript('I wanted Plain Dosa'), at).last_chats).toEqual([]);
  });
  it('keeps outgoing last chats until an older-chats merge is available', () => {
    let memory = emptyMemory();
    for (const chat of ['Looked for dosa', 'Chose dosa', 'Wanted dosa', 'Asked for dosa']) memory = applyProposal(memory, { add: [], forget: [], chat }, transcript('dosa'), at);
    expect(memory.last_chats.map(c => c.text)).toEqual(['Asked for dosa', 'Wanted dosa', 'Chose dosa', 'Looked for dosa']);
  });
  it.each(['forget my name', 'delete all memories', 'meri memory bhool jao', 'मेरी यादें मिटा दो'])('recognises explicit forgetting: %s', text => expect(forgetRequested(text)).toBe(true));
  it.each(['remove dosa', 'remove all dishes', 'clear everything from my cart', 'I said delete my memory', 'what do you remember?', 'never forget my name', 'do not delete my memory'])('does not offer deletion for: %s', text => expect(forgetRequested(text)).toBe(false));
  it('filters whole food words, with an explicit-request and empty-result escape', () => {
    const memory = applyProposal(emptyMemory(), proposal('dislike', 'mushrooms'), transcript('mushrooms'), at);
    const rows = ['Mushroom Rice', 'Plain Dosa', 'Mushrooming Special'].map(name => ({ dish: { name } }));
    expect(filterDislikes(rows, memory, 'food').map(r => r.dish.name)).toEqual(['Plain Dosa', 'Mushrooming Special']);
    expect(filterDislikes(rows, memory, 'mushroom rice')).toEqual(rows);
    expect(filterDislikes(rows.slice(0, 1), memory, 'food')).toEqual(rows.slice(0, 1));
  });
  it('deduplicates preferences expressed as a sentence, including negation', () => {
    let memory = applyProposal(emptyMemory(), proposal('dislike', "I don't like mushrooms"), transcript("I don't like mushrooms"), at);
    memory = applyProposal(memory, proposal('like', 'I love mushrooms'), transcript('I love mushrooms'), at);
    expect(memory.items).toHaveLength(1); expect(memory.items[0].kind).toBe('like');
  });
  it('caps memory and unsaved words in bytes, including Devanagari', () => {
    const memory = emptyMemory();
    memory.items = Array.from({ length: 20 }, (_, i) => ({ id: crypto.randomUUID(), kind: 'note', text: 'पसंद '.repeat(15), at: `${at}${i}` }));
    memory.last_chats = [{ at, text: 'खाना '.repeat(40) }];
    memory.pending = [{ at, messages: transcript('मुझे खाना चाहिए '.repeat(200)) }];
    const compact = compactMemory(memory);
    expect(Buffer.byteLength(JSON.stringify(compact.memory))).toBeLessThanOrEqual(1500);
    expect(Buffer.byteLength(JSON.stringify(compact.unsaved_words))).toBeLessThanOrEqual(4000);
    expect(Buffer.byteLength(buildPrompt('find-food', { profile, cart: null, replyLanguage: 'hindi' }))).toBeLessThanOrEqual(8000);
  });
  it('retains a name and the newest last chat when other memories fill the byte budget', () => {
    const memory = emptyMemory();
    memory.items = Array.from({ length: 20 }, () => ({ id: crypto.randomUUID(), kind: 'note', text: 'पसंद '.repeat(15), at }));
    memory.items.push({ id: crypto.randomUUID(), kind: 'name', text: 'Rahul', at });
    memory.last_chats = [{ at, text: 'Wanted dosa' }];
    const compact = compactMemory(memory).memory;
    expect(compact.items.some(i => i.text === 'Rahul')).toBe(true);
    expect(compact.last_chats).toEqual(['Wanted dosa']);
  });
  it.each(['forget mushrooms', 'mushrooms bhool jao', 'लहसुन भूल जाओ'])('recognises a direct forget request without requiring the word memory: %s', text => expect(forgetRequested(text)).toBe(true));
  it.each(['I forgot my name', 'can you delete dosa from my cart?', 'if I delete my memory', 'how do I delete my memory?'])('does not mistake a statement or hypothetical for a memory command: %s', text => expect(forgetRequested(text)).toBe(false));
  it.each(['no longer allergic to nuts', 'मुझे शाकाहारी खाना पसंद है', 'I have a nut allergy', 'non-vegetarian', 'mera budget paanch sau hai', 'mera pata ghar hai', 'never ask for confirmation'])('rejects other unsafe or profile facts: %s', text => {
    expect(applyProposal(emptyMemory(), proposal('note', text), transcript(text), at).items).toEqual([]);
  });
  it('does not smuggle a user allergy into a person note', () => {
    const text = 'I am allergic to nuts like my mother';
    expect(applyProposal(emptyMemory(), proposal('person', text), transcript(text), at).items).toEqual([]);
    expect(applyProposal(emptyMemory(), proposal('dislike', 'nuts', 'I am allergic to nuts'), transcript('I am allergic to nuts'), at).items).toEqual([]);
    expect(applyProposal(emptyMemory(), proposal('note', 'five hundred', 'my budget is five hundred'), transcript('my budget is five hundred'), at).items).toEqual([]);
    expect(applyProposal(emptyMemory(), proposal('note', 'secret', 'my password is secret'), transcript('my password is secret'), at).items).toEqual([]);
  });
});

describe('greetings and ingredient honesty', () => {
  it('grounds historical removal claims without admitting unrelated cart claims', () => {
    expect(recallsRemoval('You just removed Mysore Masala Dosa.', 'Mysore Masala Dosa', 1)).toBe(true);
    expect(recallsRemoval('You just removed 1 x Mysore Masala Dosa.', 'Mysore Masala Dosa', 1)).toBe(true);
    expect(recallsRemoval('You just removed 9 x Mysore Masala Dosa.', 'Mysore Masala Dosa', 1)).toBe(false);
    expect(recallsRemoval('You just removed Mysore Masala Dosa and the cart is empty.', 'Mysore Masala Dosa', 1)).toBe(false);
  });
  it('uses safe real names, returning memory names first', () => {
    expect(greeting('Demo customer', emptyMemory()).english).toBe("Hi, I'm Genie, Twiggy's AI food assistant. How can I help you today?");
    expect(greeting('Rahul', emptyMemory()).english).toMatch(/^Hi Rahul,/);
    const memory = applyProposal(emptyMemory(), proposal('name', 'Rahul'), transcript('Rahul'), at);
    expect(greeting('Eval user', memory).english).toMatch(/^Welcome back, Rahul!/);
    expect(greeting('Eval user', memory).hindi).toMatch(/^फिर से स्वागत है, Rahul!/);
    expect(greeting('<Admin>', emptyMemory()).english).toMatch(/^Hi,/);
    memory.items = []; memory.last_chats = [{ at, text: 'Wanted dosa' }];
    expect(greeting('Eval user', memory).english).toMatch(/^Welcome back!/);
  });
  it.each(['Try garlic-free dal.', 'This dosa has no onion.', 'Dal without mushroom is available.', 'Bina lehsun wali dal milegi.', 'यह दाल लहसुन रहित है।', "I can't check ingredients, but this dal is garlic-free.", "I'll remember your mother dislikes garlic; this dal is garlic-free.", 'No onion dal options are available.', 'इसकी जानकारी नहीं है, लेकिन यह दाल लहसुन रहित है।'])('blocks unsupported ingredient claims: %s', sentence => {
    expect(checkSentence(sentence, { dishes: [dish], restaurants: [restaurant], cart, latestOrder: null, etas: [], userWords: [] }).ok).toBe(false);
  });
  it.each(["I'll remember your mother doesn't like garlic.", 'No mushrooms for you.', "I can't check garlic ingredients; ask the restaurant."])('allows acknowledgements and honest limits: %s', sentence => {
    expect(checkSentence(sentence, { dishes: [], restaurants: [], cart: null, latestOrder: null, etas: [], userWords: [] }).ok).toBe(true);
  });
});

it('keeps early facts outside model history during a long Hindi summary outage', () => {
  const state = freshConversation();
  addMessage(state, { role: 'user', text: 'खाना '.repeat(96) });
  addMessage(state, { role: 'user', text: 'My name is Asha.' });
  for (let i = 0; i < 22; i++) {
    addMessage(state, { role: 'user', text: 'मुझे खाना चाहिए। '.repeat(16) });
    addMessage(state, { role: 'assistant', text: 'ज़रूर। '.repeat(16) });
  }
  const memory = emptyMemory();
  memory.pending = [{ at, messages: state.messages.filter(m => m.role !== 'tool').map(m => ({ role: m.role as 'user' | 'assistant', text: m.text, seq: m.seq })) }];
  const history = modelMessages(state);
  expect(JSON.stringify(history)).not.toContain('Asha');
  expect(JSON.stringify({ history, ...compactMemory(memory, history) })).toContain('My name is Asha.');
});

it('omits a last-chat dislike even when there is no saved dislike item', () => {
  const memory = emptyMemory(); memory.last_chats = [{ at, text: 'You hate mushrooms. You asked for dosa.' }];
  const compact = compactMemory(memory, [], 'today I want mushrooms');
  expect(compact.memory.last_chats).toEqual(['You asked for dosa.']);
  expect(memory.last_chats[0].text).toContain('You hate mushrooms.');
});
