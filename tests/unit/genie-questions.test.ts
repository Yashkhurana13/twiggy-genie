import { describe, expect, it, vi } from 'vitest';
import { freshConversation } from '@/genie/conversation';
import { TurnTools } from '@/genie/local-tools';
import type { GenieEvent } from '@/genie/events';
import { answerQuestion, cancellationQuestion, replacementQuestion } from '@/genie/questions';
import { readAnswer } from '@/genie/confirm';
import { cart, dish, order, profile, restaurant } from '../components/fixtures';

function setup(kind: 'replace-cart' | 'cancel-order' = 'replace-cart') {
  const state = freshConversation();
  const target = { dish: { ...dish, id: 'D0151', name: 'Rasmalai', restaurant_id: 'R7' }, restaurant: { ...restaurant, id: 'R7', name: 'Dosa Junction 7' }, eta_minutes: 25 };
  let current = { ...cart, restaurant: { ...restaurant, name: 'Chaat Hub 1' } };
  state.dishes = [target]; state.options = [{ ...target, reason: 'A dessert.' }]; state.latestOrder = order;
  state.pendingQuestion = kind === 'replace-cart' ? replacementQuestion(target, 1, current, 'english') : cancellationQuestion(order.id, 'english');
  const events: GenieEvent[] = [];
  const call = vi.fn(async (name: string, args: Record<string, unknown>) => {
    if (name === 'view_cart') return current;
    if (name === 'add_to_cart') {
      expect(args.replace_cart).toBe(true);
      current = { ...cart, restaurant: target.restaurant, items: [{ dish: target.dish, quantity: 1, line_total: target.dish.price }] };
      return current;
    }
    if (name === 'preview_order') return { ...current, address: 'MG Road', confirmation_id: 'secret', expires_at: new Date(Date.now() + 600000).toISOString(), needs_acknowledgement: false, reasons: [] };
    if (name === 'track_order') return order;
    if (name === 'cancel_order') return { ...order, status: 'CANCELLED', can_cancel: false };
    throw new Error(`Unexpected tool: ${name}`);
  });
  const nextTurn = (text: string) => new TurnTools({ profile, state, cart: current, mcp: { call, definitions: [], close: async () => {} }, guard: async () => {}, emit: event => events.push(event), text });
  const answer = async (text: string) => {
    const tools = nextTurn(text);
    const handled = await answerQuestion(tools, { text, via: 'typed' });
    return { tools, handled };
  };
  return { state, target, events, call, answer, nextTurn, current: () => current };
}

describe('user answers to pending cart and cancellation decisions', () => {
  it.each([
    'Replace the existing cart. Order Rasmalai from Dosa Junction 7',
    'replace it', 'swap them', 'switch the cart', 'badal do', 'badal dijiye',
    'purana hata do', 'cart khaali karo', 'cart khali karo', 'clear the cart',
    'हटा दो', 'बदल दो', 'Replace it with Rasmalai, please.',
    'SWAP the old items with Rasmalai from Dosa Junction 7!',
    'Replace the old cart; I would like Rasmalai from Dosa Junction 7.',
    'badal dijiye, mujhe Rasmalai chahiye Dosa Junction 7 se',
    'बदल दो। मुझे Dosa Junction 7 से Rasmalai चाहिए।',
  ])('accepts a clear replacement directive only for the waiting dish: %s', async text => {
    const s = setup(); const result = await s.answer(text);
    expect(result.handled).toBe(true);
    expect(s.current().restaurant?.id).toBe(s.target.restaurant.id);
    expect(s.call.mock.calls.filter(([name]) => name === 'add_to_cart')).toHaveLength(1);
    expect(s.call.mock.calls.map(([name]) => name)).not.toContain('place_order');
    expect(s.events.some(event => event.type === 'preview')).toBe(true);
    expect(s.state.pendingQuestion).toBeNull();
    expect(readAnswer(text)).toBe('other'); // Checkout's stricter parser must stay unchanged.
  });

  it.each([
    'Replace it with something else', "don't replace", 'do not replace',
    "replace only if it's cheaper", 'replace if the total is unchanged',
    'replace unless it takes longer', 'replace agar sasta hai', 'badal do mat',
    'kya replace karna zaroori hai?', 'replace it?', 'replace it？',
    'replace it or keep it', 'replace with Rasmalai but make it two',
    'बदल दो अगर सस्ता हो', 'बदल दो नहीं', 'क्या बदलना ज़रूरी है?',
  ])('does not approve an ambiguous, conditional, negative or questioning answer: %s', async text => {
    const s = setup(); await s.answer(text);
    expect(s.current().restaurant?.id).toBe(cart.restaurant?.id);
    expect(s.call.mock.calls.map(([name]) => name)).not.toContain('add_to_cart');
    expect(s.call.mock.calls.map(([name]) => name)).not.toContain('place_order');
  });

  it.each([
    'Replace with Mysore Masala Dosa from Dosa Junction 7',
    'Replace with Rasmalai from Chaat Hub 1',
    'Replace with Rasmalai and a samosa from Dosa Junction 7',
    'Replace with Rasmalai from a new restaurant',
    'Replace it with D0151',
  ])('continues as a new request when it names something else: %s', async text => {
    const s = setup(); const result = await s.answer(text);
    expect(result.handled).toBe(false); expect(s.state.pendingQuestion).toBeNull();
    expect(s.call).not.toHaveBeenCalled();
  });

  it.each([
    'cancel the existing order', 'Cancel it.', 'cancel this order with Mysore Masala Dosa',
    'order rok do', 'rok do', 'ऑर्डर रोक दो', 'रद्द कर दो',
    'Cancel my current order immediately please.', 'stop the current order',
    'order cancel kar do', 'order rok dijiye', 'रोक दो',
  ])('accepts a clear cancellation directive while its question waits: %s', async text => {
    const s = setup('cancel-order'); const result = await s.answer(text);
    expect(result.handled).toBe(true);
    expect(s.call.mock.calls.filter(([name]) => name === 'cancel_order')).toEqual([['cancel_order', { order_id: order.id }]]);
    expect(s.state.latestOrder?.status).toBe('CANCELLED'); expect(s.state.pendingQuestion).toBeNull();
  });

  it.each([
    "don't cancel", 'cancel only if it is free', 'cancel something else', 'cancel it?',
    'cancel the Rasmalai order', 'cancel order O2', 'order rok do agar late hai', 'रद्द करो अगर देर हो',
  ])('keeps the order for an unclear cancellation or a different target: %s', async text => {
    const s = setup('cancel-order'); await s.answer(text);
    expect(s.call.mock.calls.map(([name]) => name)).not.toContain('cancel_order');
    expect(s.state.latestOrder?.status).toBe('PLACED');
  });

  it.each(['replace-cart', 'cancel-order'] as const)('rephrases once, then keeps the %s decision and carries on', async kind => {
    const s = setup(kind); const original = s.state.pendingQuestion!;
    const retry = () => kind === 'replace-cart'
      ? replacementQuestion(s.target, 1, s.current(), 'english') : cancellationQuestion(order.id, 'english');
    const first = await s.answer('maybe');
    expect(first.handled).toBe(false); // The model can continue, but cannot approve the decision.
    first.tools.decision(retry());
    const question = s.events.find(event => event.type === 'question');
    expect(question?.type === 'question' && question.question).not.toBe(original.question);
    expect(s.state.pendingQuestion).not.toBeNull();
    const second = await s.answer('still not sure');
    expect(second.handled).toBe(false); expect(s.state.pendingQuestion).toBeNull();
    second.tools.decision(retry()); // A model retry cannot start the same loop again.
    expect(s.events.filter(event => event.type === 'question')).toHaveLength(1);
    expect(s.events.filter(event => event.type === 'text' && /kept/i.test(event.text))).toHaveLength(1);
    expect(s.call.mock.calls.map(([name]) => name)).not.toContain(kind === 'replace-cart' ? 'add_to_cart' : 'cancel_order');
  });
});
