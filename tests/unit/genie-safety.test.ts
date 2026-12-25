import { describe, expect, it, vi } from 'vitest';
import { mcpOrigin, modelSchema, type ToolDefinition } from '@/genie/mcp-client';
import { addMessage, mergeToolRules, readTurnRules, visibleConversation, freshConversation } from '@/genie/conversation';
import { confirmationGate } from '@/genie/confirm-gate';
import { order, cart } from '../components/fixtures';

const preview = { ...cart, confirmation_id: 'private-confirmation', address: 'MG Road', expires_at: new Date(Date.now() + 600_000).toISOString(), needs_acknowledgement: false, reasons: [] };

describe('Genie safety boundaries', () => {
  it('sends internal credentials only to configured origins or loopback', () => {
    expect(mcpOrigin('http://127.0.0.1:3000', {})).toBe('http://127.0.0.1:3000');
    expect(mcpOrigin('https://untrusted.example', { APP_URL: 'https://twiggy.example' })).toBe('https://twiggy.example');
    expect(mcpOrigin('https://twiggy.vercel.app', { VERCEL_URL: 'twiggy.vercel.app' })).toBe('https://twiggy.vercel.app');
    expect(() => mcpOrigin('https://evil.example', {})).toThrow();
    expect(() => mcpOrigin('http://127.0.0.1.evil.example', {})).toThrow();
    expect(() => mcpOrigin('http://localhost@evil.example', {})).toThrow();
  });
  it('chooses Vercel addresses by deployment priority regardless of the visitor domain', () => {
    const env = { VERCEL_ENV: 'production', VERCEL_PROJECT_PRODUCTION_URL: 'twiggy.vercel.app', VERCEL_URL: 'twiggy-preview.vercel.app' };
    expect(mcpOrigin('https://food.example', env)).toBe('https://twiggy.vercel.app');
    expect(mcpOrigin('https://food.example', { ...env, APP_URL: 'https://configured.example' })).toBe('https://configured.example');
    expect(mcpOrigin('https://food.example', { ...env, VERCEL_ENV: 'preview' })).toBe('https://twiggy-preview.vercel.app');
    expect(mcpOrigin('https://food.example', { VERCEL_URL: 'twiggy-preview.vercel.app' })).toBe('https://twiggy-preview.vercel.app');
  });
  it('derives schemas from MCP while removing the fields filled by code', () => {
    const schema: ToolDefinition['inputSchema'] = { type: 'object', properties: { diet: { type: 'string' }, exclude_allergens: { type: 'array' }, max_total: { type: 'number' }, dish_id: { type: 'string' } }, required: ['dish_id'], additionalProperties: false };
    expect(modelSchema('add_to_cart', schema).properties).toEqual({ dish_id: { type: 'string' } });
    expect(modelSchema('search_restaurants', schema).properties).toEqual(schema.properties);
  });
  it('keeps old limits, replaces a user budget, and never accepts a looser model budget', () => {
    const state = freshConversation();
    readTurnRules(state, "I am vegetarian, no peanuts, under 300");
    readTurnRules(state, 'hello'); readTurnRules(state, 'make it two');
    expect(mergeToolRules(state, { diet: 'nonveg', max_total: 900 })).toMatchObject({ diet: 'veg', exclude_allergens: ['peanut'], max_total: 300 });
    readTurnRules(state, 'budget 500');
    expect(state.rules.maxTotal).toBe(500);
  });
  it('represents vegan as veg without dairy or egg', () => {
    const state = freshConversation();
    expect(readTurnRules(state, 'vegan food')).toBe(true);
    expect(state.rules).toEqual({ diets: ['veg'], allergens: ['dairy', 'egg'], maxTotal: null });
  });
  it('never saves model-only diet or budget, but still accumulates allergens', () => {
    const state = freshConversation(); addMessage(state, { role: 'user', text: 'Find dinner.' });
    mergeToolRules(state, { diet: 'jain', max_total: 300, exclude_allergens: ['dairy'] });
    expect(state.rules).toEqual({ diets: [], allergens: ['dairy'], maxTotal: null });
  });
  it.each([
    ['teen sau, matlab 300 tak', 300], ['budget 1,000 theek hai', 1000], ['मेरे लिए budget १,५०० ठीक है', 1500], ['I can spend 300.', 300],
  ] as const)('accepts a model budget supported by saved user words: %s', (text, max_total) => {
    const state = freshConversation(); addMessage(state, { role: 'user', text });
    mergeToolRules(state, { max_total }); expect(state.rules.maxTotal).toBe(max_total);
  });
  it('does not support a budget with an assistant number or a substring of another number', () => {
    const state = freshConversation(); addMessage(state, { role: 'user', text: '3000 sounds fine.' });
    addMessage(state, { role: 'assistant', text: 'Budget 300.' });
    mergeToolRules(state, { max_total: 300 }); expect(state.rules.maxTotal).toBeNull();
  });
  it.each(['mere liye 1,000 theek hai', 'मेरे लिए १,५०० ठीक है'])('does not infer a monetary cap from a bare number: %s', text => {
    const state = freshConversation(); addMessage(state, { role: 'user', text });
    mergeToolRules(state, { max_total: 1000 }); mergeToolRules(state, { max_total: 1500 });
    expect(state.rules.maxTotal).toBeNull();
  });
  it('caps history and exposes confirmation only through the waiting preview', () => {
    const state = freshConversation();
    state.pending = { preview, stage: 'first', bill: 'seen-bill' };
    for (let i = 0; i < 20; i++) addMessage(state, { role: 'user', text: `Message ${i}` });
    const visible = visibleConversation(state, cart);
    expect(visible.messages).toHaveLength(12);
    expect(JSON.stringify(visible.messages)).not.toContain(preview.confirmation_id);
    expect(visible.preview?.preview.confirmation_id).toBe(preview.confirmation_id);
  });
});

describe('code-only confirmation gate', () => {
  function setup(needs = false) {
    const state = freshConversation();
    state.pending = { preview: { ...preview, expires_at: new Date(Date.now() + 600_000).toISOString(), needs_acknowledgement: needs, reasons: needs ? ['ABOVE_BUDGET'] : [] }, stage: 'first', bill: 'seen-bill' };
    const call = vi.fn(async () => order);
    const renew = vi.fn(async () => { state.pending = { preview, stage: 'first', bill: 'renewed-bill' }; });
    const events: unknown[] = [];
    return { state, call, renew, events, ctx: { state, call, renew, emit: (event: unknown) => events.push(event), language: 'english' as const } };
  }
  it('requires two yeses and refuses a spoken second yes, while a button is a tap', async () => {
    const s = setup(true);
    await confirmationGate(s.ctx, { text: 'yes', via: 'typed', bill: s.state.pending!.bill });
    expect(s.call).not.toHaveBeenCalled();
    expect(s.state.pending?.stage).toBe('second');
    expect(s.events).toContainEqual(expect.objectContaining({ type: 'text', text: expect.stringContaining(`₹${preview.total}`) }));
    await confirmationGate(s.ctx, { text: 'yes', via: 'voice', bill: s.state.pending!.bill });
    expect(s.call).not.toHaveBeenCalled();
    await confirmationGate(s.ctx, { action: 'confirm', via: 'voice', bill: s.state.pending!.bill });
    expect(s.call).toHaveBeenCalledWith('place_order', { confirmation_id: preview.confirmation_id, acknowledge_total: preview.total });
    expect(s.state.rules).toEqual({ diets: [], allergens: [], maxTotal: null });
  });
  it.each([
    { language: 'english', text: "No problem, I haven't ordered anything. Want something else?" },
    { language: 'hinglish', text: 'Theek hai, order nahi kiya. Kuch aur dikhaun?' },
    { language: 'hindi', text: 'ठीक है, ऑर्डर नहीं किया। कुछ और दिखाऊँ?' },
  ] as const)('declines the bill naturally in $language without ordering', async ({ language, text }) => {
    const s = setup();
    await confirmationGate({ ...s.ctx, language }, { text: 'nahi rehne do', via: 'typed' });
    expect(s.events).toContainEqual({ type: 'text', text });
    expect(s.state.pending).toBeNull(); expect(s.call).not.toHaveBeenCalled();
  });
  it('renews an expired preview once and asks again without placing', async () => {
    const s = setup();
    s.state.pending!.preview.expires_at = '2000-01-01T00:00:00.000Z';
    await confirmationGate(s.ctx, { text: 'yes', via: 'typed', bill: s.state.pending!.bill });
    expect(s.renew).toHaveBeenCalledTimes(1); expect(s.call).not.toHaveBeenCalled();
  });
  it('drops a preview for an edit, and handles a clear rejection itself', async () => {
    const s = setup();
    expect(await confirmationGate(s.ctx, { text: 'yes but make it two', via: 'typed' })).toBe(false);
    expect(s.state.pending).toBeNull();
    const rejected = setup();
    expect(await confirmationGate(rejected.ctx, { action: 'reject', via: 'typed' })).toBe(true);
    expect(rejected.state.pending).toBeNull(); expect(rejected.call).not.toHaveBeenCalled();
  });
});
