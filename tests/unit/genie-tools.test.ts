import { describe, expect, it, vi } from 'vitest';
import { TurnTools } from '@/genie/local-tools';
import { freshConversation } from '@/genie/conversation';
import type { GenieEvent } from '@/genie/events';
import { AppError } from '@/core/errors';
import { cart, dish, restaurant, profile } from '../components/fixtures';

function setup() {
  const state = freshConversation();
  const events: GenieEvent[] = [];
  const preview = { ...cart, confirmation_id: 'secret-id', expires_at: new Date(Date.now() + 600_000).toISOString(), address: 'MG Road', needs_acknowledgement: false, reasons: [] };
  const call = vi.fn(async (name: string) => name === 'preview_order' ? preview : cart);
  const tools = new TurnTools({ profile, state, cart, mcp: { call, definitions: [], close: async () => {} }, emit: event => events.push(event), guard: async () => {}, text: 'spicy food' });
  return { state, tools, events, call, preview };
}

describe('Genie local tools and checked replies', () => {
  it('only shows previously returned dishes, deduplicates them, and replaces invented reasons', async () => {
    const s = setup();
    await expect(s.tools.showOptions({ message: 'Try these.', options: [{ dish_id: 'unseen', reason: 'great' }] })).rejects.toBeInstanceOf(AppError);
    s.state.dishes.push({ dish, restaurant, eta_minutes: 25 });
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await s.tools.showOptions({ message: 'Costs ₹99999.', options: [{ dish_id: dish.id, reason: 'Costs ₹99999.' }, { dish_id: dish.id, reason: 'duplicate' }] });
    const event = s.events.find(e => e.type === 'options');
    expect(event?.type === 'options' && event.options).toHaveLength(1);
    expect(JSON.stringify(s.events)).not.toContain('99999');
    expect(warning.mock.calls.flat().every(value => typeof value === 'object' && Object.keys(value).join() === 'reason')).toBe(true);
    warning.mockRestore();
    expect(s.tools.ended).toBe(true);
  });
  it('does not treat a cart read as a search or menu that can offer cards', async () => {
    const s = setup(); await s.tools.call('view_cart', {});
    await expect(s.tools.showOptions({ message: 'Try this.', options: [{ dish_id: dish.id, reason: 'Safe' }] })).rejects.toBeInstanceOf(AppError);
  });
  it('never emits a confirmation in tool_end detail or returns it to a model', async () => {
    const s = setup();
    const result = await s.tools.call('preview_order', {});
    expect(JSON.stringify(result)).not.toContain('secret-id');
    expect(JSON.stringify(s.events.filter(e => e.type === 'tool_end'))).not.toContain('secret-id');
    expect(s.state.pending?.preview.confirmation_id).toBe('secret-id');
    expect(s.events).toContainEqual({ type: 'preview', preview: s.preview, stage: 'first' });
  });
  it('never asks twice in a row, even if called directly', () => {
    const s = setup(); s.state.clarifyStreak = 1;
    expect(() => s.tools.askUser({ question: 'What food?', choices: ['Dosa'] })).toThrow();
  });
  it('blocks a model claim that an order is placed', () => {
    const s = setup();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    s.tools.say('Order placed.');
    expect(s.events).not.toContainEqual({ type: 'text', text: 'Order placed.' });
    expect(warn).toHaveBeenCalledWith({ reason: 'No order exists.' }); warn.mockRestore();
  });
  it('checks the full saved diet intersection before adding', async () => {
    const s = setup(); s.state.rules.diets = ['veg', 'jain'];
    s.state.dishes.push({ dish: { ...dish, jain_friendly: false }, restaurant, eta_minutes: 25 });
    await expect(s.tools.call('add_to_cart', { dish_id: dish.id })).rejects.toBeInstanceOf(AppError);
    expect(s.call).not.toHaveBeenCalled();
  });
});
