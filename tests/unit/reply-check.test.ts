import { describe, expect, it } from 'vitest';
import { checkSentence, unsupportedIngredientClaim, type KnownFacts } from '@/genie/reply-check';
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
  it.each([
    ['No restaurants are open.', false], ['No results found.', false], ['You have no active orders.', false],
    ['No problem.', false], ['No changes were made.', false], ['We can continue without any problem.', false],
    ['Koi restaurant khula nahi hai.', false], ['Bina kisi dikkat ke dekh sakte hain.', false],
    ['कोई रेस्टोरेंट खुला नहीं है।', false], ['बिना किसी परेशानी के।', false], ['कोई बदलाव नहीं हुआ।', false],
    ['This dal has no garlic.', true], ['Made without onion.', true], ['Try garlic-free dal.', true],
    ['Bina lehsun wali dal.', true], ['Yeh dal bina pyaz bani hai.', true], ['यह दाल बिना लहसुन बनी है।', true],
    ['Bina lehsun.', true], ['बिना लहसुन।', true], ['Made without any onion.', true], ['Yeh dal bina kisi pyaz ke bani hai.', true],
    ['लहसुन रहित दाल।', true], ['No onion dal options are available.', true],
  ])('distinguishes ingredient content from ordinary negation: %s', (text, blocked) => {
    expect(unsupportedIngredientClaim(String(text))).toBe(blocked);
  });
  it.each([
    'No veg paneer biryani is available in Pune right now.', 'No veg paneer biryanis are available in Pune.',
    'Veg paneer biryani is not available in Pune.', "Veg paneer biryani isn't available in Pune.",
    'Veg paneer biryani is unavailable in Pune.', 'Pune mein veg paneer biryani nahi milti.',
    'Veg paneer biryani abhi available nahi hai.', 'Veg paneer biryani milti nahi hai.',
    'Pune में veg paneer biryani उपलब्ध नहीं है।', 'Veg paneer biryani अभी नहीं मिलती।',
    'Veg paneer biryani नहीं मिलता है।', 'Veg paneer biryani मिलती नहीं है।',
  ])('allows unavailable requested food with a diet prefix: %s', sentence => {
    expect(checkSentence(sentence, { ...facts, dishes: [], restaurants: [], cart: null, userWords: ['paneer based biryanis in Pune'] })).toEqual({ ok: true });
  });
  it.each(['Veg paneer biryani is available.', 'Try veg paneer biryani.', 'Veg paneer biryani milti hai.', 'Veg paneer biryani उपलब्ध है।', 'No dosa is available, but try veg paneer biryani.'])('still blocks an unsupported positive dish: %s', sentence => {
    expect(checkSentence(sentence, { ...facts, dishes: [], restaurants: [], cart: null, userWords: ['something to eat in Pune'] }).ok).toBe(false);
  });
  it('allows a diet-prefixed unavailable dish whose base name was requested', () => {
    expect(checkSentence('No veg dum biryani is available in Pune.', { ...facts, dishes: [], restaurants: [], cart: null, userWords: ['dum biryani in Pune'] })).toEqual({ ok: true });
  });
  it.each(['Try D2114.', 'Restaurant R123 is open.', '{ "message": "Hello" }', 'Call show_options now.', 'Use add_to_cart.', 'dish_id is ready.', 'max_total is 300.', '```json\n{}\n```', '<|tool_call|>', '<tool_call>', '`const x = 1;`', 'const x = 1;', 'function choose() {}'])('rejects internal syntax: %s', sentence => {
    expect(checkSentence(sentence, facts).ok).toBe(false);
  });
  it.each(['{ “message”: “Hello” }', '{ other: 1, "message": "Hello" }', 'max_total_rupees is 300.'])('also rejects quoted keys and internal argument variants: %s', sentence => {
    expect(checkSentence(sentence, facts).ok).toBe(false);
  });
  it.each(['Pav Bhaji (Special) sounds good.', 'These [mild] options look good.'])('allows ordinary brackets: %s', sentence => {
    expect(checkSentence(sentence, { ...facts, dishes: [...facts.dishes, { name: 'Pav Bhaji (Special)', price: 200 }] })).toEqual({ ok: true });
  });
  it.each(['Mysore Masala Dosa costs ₹260.', '₹260, and ready soon.', 'Two would be ₹520.', 'Two cost Rs 520.', 'Twenty cost ₹5,200.', 'Your cart is ₹1,200.', 'The cart total is Rs. 1,200.', 'Your budget is INR 650.', 'Fish Fry sounds good.'])('accepts grounded facts: %s', (sentence) => {
    expect(checkSentence(sentence, facts)).toEqual({ ok: true });
  });
  it.each(['It costs ₹999.', 'Twenty-one cost ₹5460.', 'It costs ₹260.50.', 'It costs ₹2,60.', 'It costs Rs 999.', 'It costs ₹-5.'])('rejects unsupported money: %s', (sentence) => {
    expect(checkSentence(sentence, facts).ok).toBe(false);
  });
  it('accepts names and amounts from an immutable latest order', () => {
    const known = { ...facts, latestOrder: { status: 'PLACED' as const, items: [{ name: 'Fish Fry', unit_price: 407, line_total: 407, quantity: 1 }], total: 407 } };
    expect(checkSentence('Your current order includes Fish Fry for ₹407.', known)).toEqual({ ok: true });
    expect(checkSentence('Order placed: Fish Fry for ₹407.', known).ok).toBe(false);
  });
  it('accepts a restaurant grounded only in the latest order in a fresh chat', () => {
    const latestOrder = { status: 'PLACED' as const, restaurant: { name: 'Chaat Hub 1' }, items: [], total: 0 };
    expect(checkSentence('Your order is from Chaat Hub 1.', {
      dishes: [], restaurants: [], cart: null, latestOrder, etas: [], userWords: [],
    })).toEqual({ ok: true });
  });
  it('still rejects a restaurant absent from every fact when an order restaurant is known', () => {
    const latestOrder = { status: 'PLACED' as const, restaurant: { name: 'Dilli Kitchen' }, items: [], total: 0 };
    expect(checkSentence('Your order is from Chaat Hub 1.', {
      dishes: [], restaurants: [], cart: null, latestOrder, etas: [], userWords: [],
    })).toEqual({ ok: false, reason: 'Unknown dish or restaurant.' });
  });
  it('checks old saved orders without a restaurant without crashing or inventing one', () => {
    const latestOrder = { status: 'PLACED' as const, items: [], total: 0 };
    const known = { dishes: [], restaurants: [], cart: null, latestOrder, etas: [], userWords: [] };
    expect(checkSentence('Your order total is ₹0.', known)).toEqual({ ok: true });
    expect(checkSentence('Your order is from Chaat Hub 1.', known)).toEqual({ ok: false, reason: 'Unknown dish or restaurant.' });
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
  it.each(['260 rupees', '260 rs', '260/-', '₹ 260', '260 ₹'])('reads a known price written as %s', (amount) => {
    expect(checkSentence(`It costs ${amount}.`, facts)).toEqual({ ok: true });
  });
  it.each(['999 rupees', '999 rs', '999/-', '₹ 999', '999 ₹'])('rejects an unknown price written as %s', (amount) => {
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
  it('accepts a short catalogue name inside a known full dish name, with whole words in order', () => {
    const known = { ...facts, dishes: [{ name: 'Kadai Paneer (Regular)', price: 272 }], etas: [24] };
    expect(checkSentence('Kadai Paneer add kar diya hai.', known)).toEqual({ ok: true });
    expect(checkSentence('Kadai Paneer add kar diya hai, total 272 rupaye hai aur 24 minute mein aayega.', known)).toEqual({ ok: true });
    expect(checkSentence('Butter Chicken is a good pick.', { ...facts, dishes: [{ name: 'Butter Naan', price: 272 }] }).ok).toBe(false);
    expect(checkSentence('Kadai Paneer is a good pick.', { ...facts, dishes: [{ name: 'Paneer Kadai (Regular)', price: 272 }] }).ok).toBe(false);
  });
  it('accepts a short restaurant name inside its known full name', () => {
    expect(checkSentence('Try Chaat Hub 1.', { ...facts, restaurants: [{ name: 'Chaat Hub 1 (Central)' }] })).toEqual({ ok: true });
  });
  it('does not accept pieces of a word as a known catalogue name', () => {
    expect(checkSentence('Try Kadai Paneer.', { ...facts, dishes: [{ name: 'Kadai Paneerish', price: 272 }] }).ok).toBe(false);
  });
  it('uses unmarked user numbers as limits without turning them into prices or promises', () => {
    const limited = { ...facts, dishes: [], cart: null, userWords: ['300 ke andar, 30 tak aa jaye'] };
    expect(checkSentence('Spicy veg under ₹300.', limited)).toEqual({ ok: true });
    expect(checkSentence('Nothing under 30 minutes fits.', limited)).toEqual({ ok: true });
    expect(checkSentence('Your total is ₹300.', limited).ok).toBe(false);
    expect(checkSentence('It arrives in 30 minutes.', limited).ok).toBe(false);
    expect(checkSentence('Spicy veg under ₹301.', limited).ok).toBe(false);
    expect(checkSentence('Under ₹300.', { ...limited, userWords: ['300.5 ke andar'] }).ok).toBe(false);
  });
  it.each(['rupaye', 'rupaya', 'rupay'])('validates reply currency word %s', (unit) => {
    expect(checkSentence(`Total 260 ${unit} hai.`, facts)).toEqual({ ok: true });
    expect(checkSentence(`Total 999 ${unit} hai.`, facts).ok).toBe(false);
  });
  it.each(['20-25 min', '20 to 25 minutes', '20–25 mins', '20 min to 25 minutes'])('checks both ETA range endpoints: %s', (range) => {
    expect(checkSentence(`ETA ${range}.`, { ...facts, etas: [20, 25] })).toEqual({ ok: true });
    expect(checkSentence(`ETA ${range}.`, { ...facts, etas: [20] }).ok).toBe(false);
    expect(checkSentence(`ETA ${range}.`, { ...facts, etas: [25] }).ok).toBe(false);
  });
  it.each(['₹200-300', '₹200 to ₹300', 'Rs 200–300', '200-300 rupaye', '200 rs to 300 rs'])('checks both money range endpoints: %s', (range) => {
    const known = { ...facts, dishes: [], cart: null, userWords: [] };
    expect(checkSentence(`Costs ${range}.`, { ...known, dishes: [{ name: 'Meal', price: 200 }, { name: 'Other meal', price: 300 }] })).toEqual({ ok: true });
    expect(checkSentence(`Costs ${range}.`, { ...known, dishes: [{ name: 'Meal', price: 200 }] }).ok).toBe(false);
    expect(checkSentence(`Costs ${range}.`, { ...known, dishes: [{ name: 'Meal', price: 300 }] }).ok).toBe(false);
  });
  it('accepts grounded limit ranges only when every endpoint came from the user', () => {
    const limited = { ...facts, dishes: [], cart: null, userWords: ['200 se 300 tak, 20 se 25 minute'] };
    expect(checkSentence('Budget ₹200-300.', limited)).toEqual({ ok: true });
    expect(checkSentence('Under 20-25 min.', limited)).toEqual({ ok: true });
    expect(checkSentence('Budget ₹200-301.', limited).ok).toBe(false);
    expect(checkSentence('Under 20-26 min.', limited).ok).toBe(false);
  });
  it('does not lose numbers in a chain of ranges sharing one unit', () => {
    expect(checkSentence('ETA 20-25-30 min.', { ...facts, etas: [20, 25] }).ok).toBe(false);
    expect(checkSentence('ETA 20 to 25 to 30 minutes.', { ...facts, etas: [20, 25, 30] })).toEqual({ ok: true });
    const known = { ...facts, dishes: [], cart: null, userWords: ['200 se 300 se 350 tak'] };
    expect(checkSentence('Budget ₹200-300-351.', known).ok).toBe(false);
    expect(checkSentence('Budget ₹200-300-350.', known)).toEqual({ ok: true });
  });
  it.each(['Order placed.', 'Your order has been placed.', 'I placed your order.', 'Order kar diya.', 'Order confirmed.', 'ऑर्डर हो गया।'])('rejects a false order claim: %s', (sentence) => {
    expect(checkSentence(sentence, facts).ok).toBe(false);
  });
  it('allows questions, conditions and refusals without treating them as success', () => {
    expect(checkSentence('Confirm karein?', facts)).toEqual({ ok: true });
    expect(checkSentence('Your order is not confirmed yet.', facts)).toEqual({ ok: true });
    expect(checkSentence('Your order is not placed yet.', facts)).toEqual({ ok: true });
    expect(checkSentence('Confirm the preview to place your order.', facts)).toEqual({ ok: true });
    expect(checkSentence('Order place karein?', facts)).toEqual({ ok: true });
    expect(checkSentence('Shall I place it?', facts)).toEqual({ ok: true });
  });
  it('keeps order-action wording distinct from a restaurant name', () => {
    expect(checkSentence('Try Pizza Place.', { ...facts, restaurants: [{ name: 'Pizza Place' }] })).toEqual({ ok: true });
    const previousOrder = { status: 'PLACED' as const, items: [], total: 0 };
    expect(checkSentence('Shall I place another order?', { ...facts, latestOrder: previousOrder })).toEqual({ ok: true });
    expect(checkSentence('I placed another order.', { ...facts, latestOrder: previousOrder }).ok).toBe(false);
  });
  it('allows ordinary example dialogue while still rejecting copied instructions', () => {
    const sentence = 'No safe match under ₹200. Shall I widen the budget?';
    expect(checkSentence(sentence, { ...facts, userWords: ['200 ke andar'] })).toEqual({ ok: true });
    const instruction = SKILLS.voice.match(/[\p{L}\p{N}]+/gu)!.slice(2, 10).join(' ');
    expect(checkSentence(instruction, facts).ok).toBe(false);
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


it.each(['रुपये', 'रुपए', 'रूपये', 'रूपए', 'रुपया', 'रु.', 'रु'])('checks prices and limits written with %s', unit => {
  const known = { ...facts, userWords: [`200 ${unit} के अन्दर`] };
  expect(checkSentence(`कीमत 260 ${unit} है।`, known)).toEqual({ ok: true });
  for (const ending of ['के अंदर', 'के अन्दर', 'से कम', 'तक', 'से ज़्यादा नहीं', 'से ज्यादा नहीं', 'से ज़्यादा नहीं']) {
    expect(checkSentence(`ये 200 ${unit} ${ending} हैं।`, known)).toEqual({ ok: true });
    expect(checkSentence(`ये 201 ${unit} ${ending} हैं।`, known)).toEqual({ ok: false, reason: 'Unknown price.' });
  }
  expect(checkSentence(`कीमत 999 ${unit} है।`, known)).toEqual({ ok: false, reason: 'Unknown price.' });
  expect(checkSentence(`कीमत 260-261 ${unit} है।`, known)).toEqual({ ok: false, reason: 'Unknown price.' });
  expect(checkSentence(`कीमत 260 ${unit}-261 है।`, known)).toEqual({ ok: false, reason: 'Unknown price.' });
});

it.each(['No desserts are available.', 'No dosa is available.', 'No paneer dishes under ₹50', 'koi dosa available nahi hai', 'कोई डोसा उपलब्ध नहीं है'])('accepts availability wording rather than treating it as an ingredient exclusion: %s', text => {
  expect(unsupportedIngredientClaim(text)).toBe(false);
});
