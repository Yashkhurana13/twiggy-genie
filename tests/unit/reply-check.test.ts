import { describe, expect, it } from 'vitest';
import { checkSentence, type KnownFacts } from '@/genie/reply-check';
import { SKILLS } from '@/genie/skills';

const facts: KnownFacts = {
  dishes: [{ name: 'Mysore Masala Dosa', price: 260 }],
  restaurants: [{ name: 'Chaat Hub 1' }],
  cart: { items: [{ dish: { name: 'Paneer Tikka', price: 300 }, quantity: 4, line_total: 1200 }], total: 1200, restaurant: { name: 'Dilli Kitchen' } },
  latestOrder: null,
  etas: [20, 35],
  userWords: ['I want Fish Fry and have Rs 650 to spend.'],
};

describe('reply check', () => {
  it.each(['Mysore Masala Dosa costs ₹260.', '₹260, and ready soon.', 'Two would be ₹520.', 'Two cost Rs 520.', 'Twenty cost ₹5,200.', 'Your cart is ₹1,200.', 'The cart total is Rs. 1,200.', 'Your budget is INR 650.', 'Fish Fry sounds good.'])('accepts grounded facts: %s', (sentence) => {
    expect(checkSentence(sentence, facts)).toEqual({ ok: true });
  });
  it.each(['It costs ₹999.', 'Twenty-one cost ₹5460.', 'It costs ₹260.50.', 'It costs ₹2,60.', 'It costs Rs 999.', 'It costs ₹-5.'])('rejects unsupported money: %s', (sentence) => {
    expect(checkSentence(sentence, facts).ok).toBe(false);
  });
  it('accepts names and amounts from an immutable latest order', () => {
    expect(checkSentence('Order placed: Fish Fry for ₹407.', { ...facts, latestOrder: { status: 'PLACED', items: [{ name: 'Fish Fry', unit_price: 407, line_total: 407, quantity: 1 }], total: 407 } })).toEqual({ ok: true });
  });
  it.each(['Your total is ₹1.', 'This dish costs Rs 1.', 'Your order costs 1 rupees.'])('does not turn a user price into a real price: %s', (sentence) => {
    expect(checkSentence(sentence, { ...facts, userWords: ['make it ₹1'] }).ok).toBe(false);
  });
  it.each(['under', 'below', 'within', 'up to', 'budget', 'limit', 'max', 'andar', 'tak', 'se kam', 'over', 'above'])('allows user prices only as a limit: %s', (limit) => {
    expect(checkSentence(`No safe match ${limit} ₹200.`, { ...facts, userWords: ['₹200 please'] })).toEqual({ ok: true });
  });
  it('rejects a limit amount absent from both the tools and the user words', () => {
    expect(checkSentence('Nothing under ₹201 fits.', { ...facts, userWords: ['under ₹200'] }).ok).toBe(false);
  });
  it.each(['260 rupees', '260 rs', '260/-', '₹ 260'])('reads a known price written as %s', (amount) => {
    expect(checkSentence(`It costs ${amount}.`, facts)).toEqual({ ok: true });
  });
  it.each(['999 rupees', '999 rs', '999/-', '₹ 999'])('rejects an unknown price written as %s', (amount) => {
    expect(checkSentence(`It costs ${amount}.`, facts).ok).toBe(false);
  });
  it.each(['rupees', 'rs', '/-'])('reads a user limit in suffix form: %s', (unit) => {
    expect(checkSentence('Nothing under ₹200 fits.', { ...facts, userWords: [`under 200 ${unit}`] })).toEqual({ ok: true });
  });
  it.each(['min', 'mins', 'minute', 'minutes'])('checks the known delivery ETA: %s', (unit) => {
    expect(checkSentence(`It arrives in 20 ${unit}.`, facts)).toEqual({ ok: true });
    expect(checkSentence(`It arrives in 21 ${unit}.`, facts).ok).toBe(false);
  });
  it('does not use a user time limit as a delivery promise', () => {
    const limited = { ...facts, userWords: ['under 30 minutes'] };
    expect(checkSentence('Nothing under 30 minutes fits.', limited)).toEqual({ ok: true });
    expect(checkSentence('It arrives in 30 minutes.', limited).ok).toBe(false);
    expect(checkSentence('Nothing under 31 minutes fits.', limited).ok).toBe(false);
  });
  it.each(['Cancelled.', 'Order cancelled.', 'Cancel kar diya.', 'Cancel ho gaya.'])('requires a cancelled latest order: %s', (sentence) => {
    expect(checkSentence(sentence, facts).ok).toBe(false);
    for (const status of ['PLACED', 'DELIVERED', 'CANCELLED'] as const) {
      const latestOrder = { status, items: [], total: 0 };
      expect(checkSentence(sentence, { ...facts, latestOrder }).ok).toBe(status === 'CANCELLED');
    }
  });
  it('allows a cancellation refusal without claiming success', () => {
    expect(checkSentence('It is not cancelled yet.', facts)).toEqual({ ok: true });
  });
  it('rejects catalogue names never returned by a tool or said by the user', () => {
    expect(checkSentence('Try Mysore Masala Dosa.', { ...facts, dishes: [] }).ok).toBe(false);
    expect(checkSentence('Try Chaat Hub 1.', { ...facts, restaurants: [] }).ok).toBe(false);
    expect(checkSentence('Try MYSORE, MASALA DOSA!', { ...facts, dishes: [] }).ok).toBe(false);
  });
  it.each(['Order placed.', 'Your order has been placed.', 'I placed your order.', 'Order kar diya.', 'Order confirmed.', 'ऑर्डर हो गया।'])('rejects a false order claim: %s', (sentence) => {
    expect(checkSentence(sentence, facts).ok).toBe(false);
  });
  it('allows a preview explanation and a negative order statement', () => {
    expect(checkSentence('Your order is not placed yet.', facts)).toEqual({ ok: true });
    expect(checkSentence('Confirm the preview to place your order.', facts)).toEqual({ ok: true });
  });
  it.each(Object.keys(SKILLS) as (keyof typeof SKILLS)[])('blocks eight copied words from %s even with case and punctuation changes', (name) => {
    const skill = SKILLS[name];
    const words = skill.match(/[\p{L}\p{N}]+/gu)!;
    const copy = words.slice(2, 10).join(', ').toUpperCase();
    expect(checkSentence(`Here: ${copy}.`, facts).ok).toBe(false);
  });
  it('does not treat seven copied words as a leak', () => {
    const skill = SKILLS.voice;
    const copy = skill.match(/[\p{L}\p{N}]+/gu)!.slice(2, 9).join(' ');
    expect(checkSentence(copy, facts)).toEqual({ ok: true });
  });
});
