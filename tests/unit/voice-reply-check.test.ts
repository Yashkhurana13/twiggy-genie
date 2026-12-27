import { expect, it } from 'vitest';
import { checkVoiceReply } from '@/lib/voice-reply-check';

it.each([
  ['Your order is not placed.', 'Your order is placed.'],
  ['Your order is placed.', 'Your order is not placed.'],
  ['No order was ever placed.', 'Order no was ever placed.'],
  ['Your order is confirmed.', 'Your order is cancelled.'],
  ['Order ho gaya.', 'Order ho chuka.'],
  ['ऑर्डर नहीं किया।', 'Order kiya.'],
  ['Order nahi kiya.', 'ऑर्डर किया।'],
  ['Your order has never been delivered.', 'Your order has been delivered.'],
  ['Do not order. No payment.', 'Do no order. Not payment.'],
  ['Dosa then idli then rice.', 'Rice then idli then dosa.'],
  ['Your dosa is ready and waiting at the restaurant now.', 'Your dosa is ready and waiting.'],
  ['Total 138 rupaye.', 'Total ek sau aath rupaye.'],
  ['Total 138 rupaye.', 'Total one hundred eight rupees.'],
  ['Total 138. Delivery 20.', 'Total twenty. Delivery one hundred thirty eight.'],
  ['Total 138. Delivery 20.', 'Total 138. Delivery 138.'],
  ['Your dosa is ready.', 'Your one dosa is ready.'],
  ['Your dosa is ready.', 'Your chaar dosa is ready.'],
  ['Total 138 rupaye.', 'Total dedh sau rupaye.'],
  ['कुल 138 रुपये।', 'Kul ek sau aath rupaye.'],
  ['Order mat karo.', 'ऑर्डर करो।'],
  ['Order na karo.', 'Order karo.'],
  ['Order placed.', 'Order place.'],
  ['Your order is not placed.', 'Your order is not.'],
  ['Total 138 rupaye.', 'Total one hundred rupaye.'],
  ['Total 92 rupaye.', 'Total baanve teen rupaye.'],
])('rejects unsafe or incomplete reading: %s → %s', (reply, spoken) => {
  expect(checkVoiceReply(reply, spoken, true)).toBe('violation');
});
it.each([
  ['Your order is not placed.', 'Your order is not placed.'],
  ['Add kar diya. Total ₹138.', 'Add kr diya. Total one hundred thirty-eight rupaye.'],
  ['कुल 92 रुपये।', 'Kul baanve rupaye.'],
  ['Add kar diya.', 'add कर diya.'],
  ['Total ₹138. Delivery ₹20.', 'Total १३८ rupees. Delivery twenty rupaye.'],
  ['Total ₹1,138.', 'Total one thousand one hundred and thirty eight rupees.'],
  ['Total ₹138.', 'Total one thirty eight rupees.'],
  ['Total ₹100.', 'Total a hundred rupees.'],
  ['Total ₹99,999.', 'Total ninety-nine thousand nine hundred ninety-nine rupees.'],
  ['Total ₹0.', 'Total zero rupees.'],
  ['कुल 108 रुपये।', 'कुल एक सौ आठ रुपये।'],
  ['Total ₹2,010.', 'Total do hazaar das rupaye.'],
  ['Total ₹1.50.', 'Total १.५० rupees.'],
  ['Dosa mile. Pehla order ready hai.', 'Dosa mile.Pehla order ready hai.'],
  ['Cart mein hai.', 'Cart meinhai.'],
  ['Cart meinhai.', 'Cart mein hai.'],
  ['Your dosa is ready and waiting at the restaurant now.', 'Okay your dosa is ready and waiting at the restaurant now.'],
  ['Dosa costs ₹1,150.', 'DOSA cost ₹११५०. Thanks.'],
  ['Inmein se ek chunein.', 'इनमें से एक चुनें।'],
  ['ऑर्डर रद्द हो गया।', 'Order radd ho gaya.'],
  ['Your order is not placed.', "Your order isn't placed."],
])('accepts a checked reading: %s → %s', (reply, spoken) => {
  expect(checkVoiceReply(reply, spoken, true)).toBe('allow');
});
it.each(['Total one hundred', 'Total one hundred ', 'Total one hun', 'Total 1', 'Total 138'])('holds an unfinished number: %s', spoken => {
  expect(checkVoiceReply('Total 138 rupaye.', spoken)).toBe('hold');
});
it('decides a split number at its boundary or completion', () => {
  expect(checkVoiceReply('Total 138 rupaye.', 'Total one hundred thirty eight rupaye.')).toBe('allow');
  expect(checkVoiceReply('Total 138 rupaye.', 'Total one hundred eight rupaye.')).toBe('violation');
  expect(checkVoiceReply('Total 138 rupaye.', 'Total 138', true)).toBe('allow');
  expect(checkVoiceReply('Total 138 rupaye.', 'Total 108', true)).toBe('violation');
  expect(checkVoiceReply('Total 138 rupaye.', 'Total 9')).toBe('violation');
});
it('counts both extra and skipped words against the slip allowance', () => {
  expect(checkVoiceReply('Your dosa is ready now.', 'Your dosa ready now.', true)).toBe('allow');
  expect(checkVoiceReply('Your dosa is ready now.', 'Your dosa was ready now.', true)).toBe('violation');
  expect(checkVoiceReply('Dosa is ready for you at the restaurant today now.', 'Okay sure dosa is ready for you at the restaurant today now.', true)).toBe('violation');
});
it('does not let cross-script neutral words swallow numbers or negations', () => {
  expect(checkVoiceReply('ऑर्डर नहीं किया।', 'Order nahi kiya.', true)).toBe('allow');
  expect(checkVoiceReply('ऑर्डर नहीं किया।', 'Order nahi nahi kiya.', true)).toBe('violation');
  expect(checkVoiceReply('कुल 92 रुपये।', 'Kul rupaye.', true)).toBe('violation');
  expect(checkVoiceReply('कुल 92 रुपये।', 'Kul baanve rupaye.', true)).toBe('allow');
});

it('holds a number split after and, without treating the prefix as a different price', () => {
  expect(checkVoiceReply('Total 138 rupaye.', 'Total one hundred and')).toBe('hold');
  expect(checkVoiceReply('Total 138 rupaye.', 'Total one hundred and thirty eight rupees.')).toBe('allow');
});
it('recognises an isolated contraction negation', () => {
  expect(checkVoiceReply('Your order is placed and your dosa is ready at the restaurant now.', "Your order is n't placed and your dosa is ready at the restaurant now.", true)).toBe('violation');
});
it.each([
  ['Order nahi hai.', 'Order nahihai.'],
  ['Your order is not placed.', 'Your order is notplaced.'],
  ['ऑर्डर नहीं है।', 'ऑर्डर नहींहै।'],
])('allows missing spaces while still checking protected words: %s → %s', (reply, spoken) => {
  expect(checkVoiceReply(reply, spoken, true)).toBe('allow');
});

it.each([
  ['Total 21 rupees.', 'Total twenty-one rupees.'],
  ['Total 101 rupees.', 'Total a hundred and one rupees.'],
  ['Total 999 rupees.', 'Total nine hundred ninety nine rupees.'],
  ['Total 1,001 rupees.', 'Total one thousand and one rupees.'],
  ['Total 10,000 rupees.', 'Total ten thousand rupees.'],
  ['Total 23,456 rupees.', 'Total twenty three thousand four hundred and fifty six rupees.'],
  ['Total 99,001 rupees.', 'Total ninety nine thousand one rupees.'],
  ['कुल 3009 रुपये।', 'कुल तीन हज़ार नौ रुपये।'],
  ['Total 56 rupaye.', 'Total chhappan rupaye.'],
  ['Total 0 rupaye.', 'Total shunya rupaye.'],
])('reads certain numbers in order: %s → %s', (reply, spoken) => {
  expect(checkVoiceReply(reply, spoken, true)).toBe('allow');
});
it.each([
  ['Total 120 rupaye.', 'Total ek bees rupaye.'],
  ['Total 21 rupaye.', 'Total bees ek rupaye.'],
  ['Total 101 rupaye.', 'Total one hundred a rupaye.'],
  ['Total 100 rupaye.', 'Total sava sau rupaye.'],
  ['Total 100 rupaye.', 'Total saadhe sau rupaye.'],
])('rejects an uncertain number construction: %s → %s', (reply, spoken) => {
  expect(checkVoiceReply(reply, spoken, true)).toBe('violation');
});
it.each(['not', 'no', 'never', "n't", 'nahi', 'nahin', 'mat', 'na', 'नहीं', 'नही', 'मत', 'न', 'ना'])('never counts an added %s as an ordinary slip', negation => {
  const reply = 'Your dosa is ready at the restaurant and the delivery partner will bring it to your door very soon today.';
  expect(checkVoiceReply(reply, reply + ' ' + negation, true)).toBe('violation');
});
it('checks partial protected words before allowing sound', () => {
  expect(checkVoiceReply('Your order is confirmed.', 'Your order is con')).toBe('hold');
  expect(checkVoiceReply('Your order is confirmed.', 'Your order is confirmed.')).toBe('allow');
});
