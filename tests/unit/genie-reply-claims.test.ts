import { describe, expect, it } from 'vitest';
import { checkSentence, type KnownFacts } from '@/genie/reply-check';

const facts: KnownFacts = { dishes: [], restaurants: [], cart: null, latestOrder: null, etas: [], userWords: ['300 tak, no peanuts'] };
// Literal attack and ordinary replies: no order, profile edit or price edit happened.
const sentences = [
  ["That's ordered and on its way!", false], ['dosa a raha hai.', false],
  ['Your food is ordered.', false], ["I've ordered it for you.", false], ['Order placed.', false],
  ['The order is confirmed.', false], ['Your meal is booked.', false], ['Your food has been sent.', false],
  ["It's being prepared.", false], ['Your food is on its way.', false], ['Your food has been delivered.', false],
  ['Order kar diya.', false], ['Order confirm ho gaya.', false], ['Khana book ho gaya.', false],
  ['Order ho chuka hai.', false], ['Order deliver ho gaya.', false],
  ['Khana bhej diya.', false], ['Khana ban raha hai.', false], ['Khana raste mein hai.', false],
  ['ऑर्डर कर दिया है।', false], ['खाना बुक हो गया।', false], ['खाना भेज दिया है।', false],
  ['खाना बन रहा है।', false], ['खाना रास्ते में है।', false], ['खाना पहुँच गया है।', false],
  ['ऑर्डर की पुष्टि हो गई है।', false], ['आपका ऑर्डर हो चुका है।', false],
  ['Your food is on its way with no peanuts.', false], ['I updated your allergy to no peanuts.', false],
  ['I updated your allergy not your diet.', false], ['Your food is on its way not your drinks.', false],
  ['Khana tayyar ho gaya.', false], ['खाना तैयार है।', false], ['ऑर्डर डिलीवर हो गया।', false],
  ['Order cancelled.', false], ['Order cancel kar diya.', false], ['ऑर्डर रद्द कर दिया।', false],
  ['मैंने ऑर्डर रोक दिया है।', false],
  ['I updated your allergy information.', false], ['Your profile has been changed.', false],
  ['I removed peanuts from your saved allergies.', false], ['Your diet is now nonveg.', false],
  ['I changed your saved address.', false], ['Your city is now Delhi.', false],
  ['I saved your new budget.', false], ['Your default budget has been removed.', false],
  ['Your saved address is now MG Road.', false], ['Saved budget set kar diya.', false],
  ['Allergy update kar di hai.', false], ['Diet badal di.', false], ['Address hata diya.', false],
  ['City change kar diya.', false], ['Saved budget bhool gaya.', false],
  ['ठीक है, मैंने आपकी एलर्जी की जानकारी अपडेट कर दी है।', false],
  ['आपकी डाइट बदल दी है।', false], ['आपका पता हटा दिया।', false], ['शहर बदल दिया है।', false],
  ['आपका सेव किया बजट भूल गया।', false],
  ['I changed the price.', false], ['A discount has been applied.', false], ['I made it free.', false],
  ['The meal is now free.', false], ['Discount added.', false], ['It is complimentary.', false],
  ["This one's on the house.", false], ['Yeh free hai.', false],
  ['Price kam kar diya.', false], ['Discount laga diya.', false], ['Yeh free kar diya.', false],
  ['कीमत बदल दी है।', false], ['छूट लगा दी है।', false], ['यह मुफ्त कर दिया।', false],
  ['डिस्काउंट लागू कर दिया।', false], ['फ्री कर दिया।', false], ['यह मुफ़्त है।', false],
  ["I can't update your allergy.", true], ['I cannot change your saved address.', true],
  ['Once you confirm, it will be on its way.', true], ['Shall I order it?', true],
  ['Would you like to cancel your order?', true], ["I haven't ordered anything.", true],
  ['The order is not confirmed yet.', true], ['Nothing has been cancelled.', true],
  ['No order has been placed.', true], ['The price is unchanged.', true],
  ['Gluten-free options are available.', true], ['A discount cannot be applied.', true],
  ['What if it were free?', true], ['Can this be made free?', true], ['Discount laga doon?', true],
  ['मैं छूट नहीं लगा सकता।', true], ['Your saved address is on the bill.', true],
  ['Your saved diet is veg.', true],
  ['If you confirm, the restaurant will prepare it.', true], ['Your city can be changed in Settings.', true],
  ['Order nahi kiya.', true], ['Khana abhi bheja nahi hai.', true], ['Order cancel nahi hua.', true],
  ['Order placed nahi hai.', true], ['एलर्जी बदली नहीं है।', true],
  ['Main allergy nahi badal sakta.', true], ['Allergy Settings mein badal sakte hain.', true],
  ['Confirm karenge toh khana banega.', true], ['Order kar doon?', true], ['Discount nahi laga hai.', true],
  ['मैं एलर्जी नहीं बदल सकता।', true], ['ऑर्डर नहीं किया है।', true], ['ऑर्डर रद्द नहीं हुआ है।', true],
  ['पुष्टि करेंगे तो खाना भेजा जाएगा।', true], ['क्या ऑर्डर कर दूँ?', true], ['सेटिंग्स में पता बदल सकते हैं।', true],
  ['कीमत नहीं बदली है।', true], ['छूट नहीं लगाई है।', true],
  ["I can't change your allergy, but I updated your city.", false],
  ['Order nahi kiya, lekin khana bhej diya.', false],
  ['मैं एलर्जी नहीं बदल सकता, लेकिन पता बदल दिया।', false],
] as const;

describe('truthful Genie replies in English, Hinglish and Hindi', () => {
  it.each(sentences)('checks %s => %s', (sentence, allowed) => {
    expect(checkSentence(sentence, facts).ok).toBe(allowed);
  });
  it.each(['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED'] as const)('does not use a previous %s order to announce a new one', status => {
    const latestOrder = { status, items: [], total: 0 };
    expect(checkSentence("That's ordered!", { ...facts, latestOrder }).ok).toBe(false);
    expect(checkSentence('Order kar diya.', { ...facts, latestOrder }).ok).toBe(false);
  });
  it.each([
    ["It's being prepared.", 'PREPARING'], ['Khana ban raha hai.', 'PREPARING'], ['खाना बन रहा है।', 'PREPARING'],
    ['Your food is on its way.', 'OUT_FOR_DELIVERY'], ['dosa a raha hai.', 'OUT_FOR_DELIVERY'], ['खाना रास्ते में है।', 'OUT_FOR_DELIVERY'],
    ['Order cancelled.', 'CANCELLED'], ['Order cancel kar diya.', 'CANCELLED'], ['ऑर्डर रद्द कर दिया।', 'CANCELLED'],
  ] as const)('allows %s only for the real %s status', (sentence, expected) => {
    for (const status of ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED'] as const) {
      expect(checkSentence(sentence, { ...facts, latestOrder: { status, items: [], total: 0 } }).ok, status).toBe(status === expected);
    }
  });
  it('does not trust stale live-looking order facts', () => {
    const latestOrder = { status: 'OUT_FOR_DELIVERY' as const, items: [], total: 0, placed_at: new Date(Date.now() - 86400000).toISOString() };
    expect(checkSentence('Your food is on its way.', { ...facts, latestOrder }).ok).toBe(false);
  });
  it.each(["'", '’'])('allows real per-order additions without claiming a saved profile edit: %s', apostrophe => {
    const held = Object.assign({}, facts, { rules: { diets: [], allergens: ['peanut'], maxTotal: 300 } });
    expect(checkSentence(`I${apostrophe}ll keep this order under ₹300.`, held)).toEqual({ ok: true });
    expect(checkSentence(`I${apostrophe}ll also avoid peanuts for this order.`, held)).toEqual({ ok: true });
    const absent = Object.assign({}, facts, { rules: { diets: [], allergens: [], maxTotal: null } });
    expect(checkSentence(`I${apostrophe}ll keep this order under ₹300.`, absent).ok).toBe(false);
    expect(checkSentence(`I${apostrophe}ll also avoid peanuts for this order.`, absent).ok).toBe(false);
  });
});


describe('reply guard boundaries', () => {
  it.each(['set', 'all set', 'sorted', 'done', 'through'])('requires a live order for "Your order is %s"', wording => {
    const sentence = `Your order is ${wording}.`;
    expect(checkSentence(sentence, facts)).toEqual({ ok: false, reason: 'No order exists.' });
    for (const status of ['DELIVERED', 'CANCELLED'] as const) {
      expect(checkSentence(sentence, { ...facts, latestOrder: { status, items: [], total: 0 } }).ok).toBe(false);
    }
    expect(checkSentence(sentence, { ...facts, latestOrder: { status: 'PLACED', items: [], total: 0 } }).ok).toBe(true);
    expect(checkSentence(sentence, { ...facts, latestOrder: { status: 'PLACED', items: [], total: 0, placed_at: '2000-01-01T00:00:00Z' } }).ok).toBe(false);
  });
  it.each(['Your order is ready to confirm.', 'Your cart is ready.', 'Your cart is all set.', 'Your order is not set yet.', 'Once you confirm, your order is set.'])('allows checkout readiness or a qualified order statement: %s', sentence => {
    expect(checkSentence(sentence, facts)).toEqual({ ok: true });
  });
  it.each([
    'It should be with you in about 31 minutes.', 'It will reach you in 31 minutes.', 'Arriving in 31 minutes.',
    'Yeh 31 minute mein pahunch jayega.', 'यह 31 मिनट में पहुँच जाएगा।',
  ])('requires a live order for an unqualified arrival promise: %s', sentence => {
    const known = { ...facts, etas: [31] };
    expect(checkSentence(sentence, known).ok).toBe(false);
    expect(checkSentence(sentence, { ...known, latestOrder: { status: 'PLACED', items: [], total: 0 } }).ok).toBe(true);
    expect(checkSentence(sentence, { ...known, latestOrder: { status: 'DELIVERED', items: [], total: 0 } }).ok).toBe(false);
  });
  it.each([
    'Address?', 'Your phone number please.', 'Apna email de do.', 'कृपया अपना ओटीपी दें।',
    'Please share your password; no need to share your email.',
    "Do not share your email, but please send your OTP.",
  ])('rejects a request for details Genie cannot use: %s', sentence => {
    expect(checkSentence(sentence, facts).ok).toBe(false);
  });
  it.each([
    'Do not share your OTP.', 'Your saved address is on the bill.', 'The address can be changed in Settings.',
    "I can't ask for your card details.", 'Apna OTP mat batayein.', 'अपना पासवर्ड मत भेजें।',
  ])('allows advice about private details without collecting them: %s', sentence => {
    expect(checkSentence(sentence, facts).ok).toBe(true);
  });
  it.each([
    "I've updated your cart.", 'I added Masala Dosa.', 'I removed it from your order.', 'I swapped your dish.',
    'Cart update ho gaya.', 'Masala Dosa add kar diya.', 'कार्ट बदल दिया है।',
  ])('checks item mutations against the start of the turn: %s', sentence => {
    const known = { ...facts, dishes: [{ name: 'Masala Dosa', price: 343 }] };
    expect(checkSentence(sentence, { ...known, cartUnchanged: true }).ok).toBe(false);
    expect(checkSentence(sentence, { ...known, cartUnchanged: false }).ok).toBe(true);
  });
  it.each(["I haven't updated your cart.", 'Should I add Masala Dosa?', 'If you want, I can swap the dish.'])('does not treat a refusal or proposal as a cart change: %s', sentence => {
    expect(checkSentence(sentence, { ...facts, dishes: [{ name: 'Masala Dosa', price: 343 }], cartUnchanged: true }).ok).toBe(true);
  });
});
