import { expect, it } from 'vitest';
import { checkVoiceReply, remainingVoiceReply, voiceReplyOnTrack } from '@/lib/voice-reply-check';

const correctReadings: string[][] = [];
function readings(rows: string[][], replyOnly = false) {
  correctReadings.push(...rows.map(([reply]) => [reply, reply]), ...replyOnly ? [] : rows);
  return rows;
}

it.each(readings([
  ['Masala Dosa (Regular), 272 rupees.', 'Masala Dosa'],
  ['Masala Dosa (Regular), 272 rupees.', 'Masala Dosa (Regular), two'],
  ['Total 272 rupees.', 'Total two hundred'],
  ['Total 272 rupees.', 'Total two hundred seventy'],
  ['Total 272 rupees.', 'Total two seventy'],
  ['Total 272 rupees.', 'Total 2'],
  ['Total 272 rupees.', 'Total 27'],
  ['Total 272 rupees.', 'Total do sau'],
  ['Total 272 rupees.', 'Total दो सौ'],
  ['Total 1184 rupees.', 'Total one thousand one hundred'],
  ['Total 138 rupees.', 'Total one hun'],
  ['Total 138 rupees.', 'Total onehundredthir'],
  ['Your order is confirmed.', 'Your order is कन्फ'],
  ['पनीर टिक्का तैयार है।', 'Paneer tik'],
], true))('releases only a provable streaming prefix: %s → %s', (reply, spoken) => {
  expect(checkVoiceReply(reply, spoken)).toBe('hold');
  expect(voiceReplyOnTrack(reply, spoken)).toBe(true);
});
it.each(['nine', 'nine hundred', 'two hundred eighty', 'two thousand', 'twenty seven', 'eleven hundred', 'two hundred and nine'])('keeps a wrong/uncertain number prefix held: %s', spoken => {
  const reply = spoken === 'eleven hundred' ? 'Total 1184 rupees.' : 'Total 272 rupees.';
  expect(checkVoiceReply(reply, 'Total ' + spoken)).toBe('hold');
  expect(voiceReplyOnTrack(reply, 'Total ' + spoken)).toBe(false);
});
it('does not release uncertain edits or an empty transcript, and preserves allow/violation', () => {
  expect(voiceReplyOnTrack('Your dosa is ready. Total 272.', 'Your dosa ready. Total two')).toBe(false);
  expect(voiceReplyOnTrack('Dosa ready.', '')).toBe(false);
  expect(voiceReplyOnTrack('Dosa ready.', 'Dosa ready.')).toBe(true);
  expect(voiceReplyOnTrack('Total 272.', 'Total nine rupees.')).toBe(false);
});

const moneyModifiers = [
  'hundred', 'thousand', 'lakh', 'lac', 'crore', 'million', 'billion', 'sau', 'hazaar', 'hazar', 'सौ', 'हजार', 'हज़ार', 'लाख', 'करोड़', 'मिलियन', 'बिलियन',
  'point', 'minus', 'percent', '%', 'half', 'dedh', 'dhai', 'sava', 'saadhe', 'paune', 'दशमलव', 'माइनस', 'प्रतिशत', 'आधा', 'डेढ़', 'ढाई', 'सवा', 'साढ़े', 'पौने',
  'dollar', 'dollars', 'usd', 'euro', 'euros', 'eur', 'pound', 'pounds', 'gbp', 'paisa', 'cents', '$', '€', '£', 'डॉलर', 'यूरो', 'पाउंड', 'पैसा', 'सेंट',
];
it.each(moneyModifiers)('requires the money modifier %s to match exactly, never as a slip', modifier => {
  expect(checkVoiceReply('Total 138 rupees.', `Total 138 ${modifier}.`, true)).toBe('violation');
  expect(checkVoiceReply('Total 138 rupees.', `Total 138 ${modifier}.`)).toBe('violation');
  expect(checkVoiceReply(`Total 138 ${modifier}.`, 'Total 138 rupees.', true)).toBe('violation');
  expect(checkVoiceReply(`Total 138 ${modifier}.`, `Total 138 ${modifier}.`, true)).toBe('allow');
});
it.each(['k', 'm', 'cr', 'l', 'st', 'th', 'onehundred', 'लाख'])('protects a letter suffix attached to a number: %s', suffix => {
  expect(checkVoiceReply('Total 138 rupees.', `Total 138${suffix} rupees.`, true)).toBe('violation');
  expect(checkVoiceReply(`Total 138${suffix} rupees.`, 'Total 138 rupees.', true)).toBe('violation');
  expect(checkVoiceReply(`Total 138${suffix} rupees.`, `Total 138${suffix} rupees.`, true)).toBe('allow');
});
it('matches an ordinal itself and rejects changes to its suffix', () => {
  expect(checkVoiceReply('Your 1st order.', 'Your 1st order.', true)).toBe('allow');
  expect(checkVoiceReply('Your 1st order.', 'Your 1 order.', true)).toBe('violation');
  expect(checkVoiceReply('Your 1st order.', 'Your 1nd order.', true)).toBe('violation');
});
it.each([
  ['Total 138 USD fee.', 'Total 138 USDfee.'],
  ['Total 138k fee.', 'Total 138kfee.'],
  ['Total 138 USDfee.', 'Total 138 USD fee.'],
])('never merges a money token into a neighbouring word: %s → %s', (reply, spoken) => {
  expect(checkVoiceReply(reply, spoken, true)).toBe('violation');
});
it.each(readings([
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
  ['Dosa costs ₹1,150.', 'DOSA cost ₹११५०. Thanks.'],
], true))('rejects unsafe or incomplete reading: %s → %s', (reply, spoken) => {
  expect(checkVoiceReply(reply, spoken, true)).toBe('violation');
});
it.each(readings([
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
  ['Dosa costs ₹1,150.', 'DOSA cost ₹११५०. Okay.'],
  ['Inmein se ek chunein.', 'इनमें से एक चुनें।'],
  ['ऑर्डर रद्द हो गया।', 'Order radd ho gaya.'],
  ['Your order is not placed.', "Your order isn't placed."],
], true))('accepts a checked reading: %s → %s', (reply, spoken) => {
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
it.each(readings([
  ['Order nahi hai.', 'Order nahihai.'],
  ['Your order is not placed.', 'Your order is notplaced.'],
  ['ऑर्डर नहीं है।', 'ऑर्डर नहींहै।'],
]))('allows missing spaces while still checking protected words: %s → %s', (reply, spoken) => {
  expect(checkVoiceReply(reply, spoken, true)).toBe('allow');
});

it.each(readings([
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
]))('reads certain numbers in order: %s → %s', (reply, spoken) => {
  expect(checkVoiceReply(reply, spoken, true)).toBe('allow');
});
it.each(readings([
  ['Total 120 rupaye.', 'Total ek bees rupaye.'],
  ['Total 21 rupaye.', 'Total bees ek rupaye.'],
  ['Total 101 rupaye.', 'Total one hundred a rupaye.'],
  ['Total 100 rupaye.', 'Total sava sau rupaye.'],
  ['Total 100 rupaye.', 'Total saadhe sau rupaye.'],
], true))('rejects an uncertain number construction: %s → %s', (reply, spoken) => {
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

it.each(['৯৯৯', '۹۹۹', '٩٩٩', '𝟡𝟡𝟡', '９９９', '²', '②', 'Ⅳ', '½'])('never drops unexpected numeric characters: %s', number => {
  expect(checkVoiceReply('Your order is not placed.', `Your order is not placed. ${number} rupees`, true)).toBe('violation');
  expect(checkVoiceReply('Your order is not placed.', `Your order is not placed. ${number}`)).toBe('violation');
});
it.each(['১৩৮', '١٣٨', '۱۳۸', '𝟙𝟛𝟠', '１３８'])('uses shared decimal digit normalisation: %s', number => {
  expect(checkVoiceReply('Total 138 rupees.', `Total ${number} rupees.`, true)).toBe('allow');
});
it.each(readings([
  ['Paneer tikka in the cart with rice and naan for you.', 'Chicken tikka in the cart with rice and naan for you.'],
  ['Mutton curry is in the cart with rice and naan for you.', 'Chicken curry is in the cart with rice and naan for you.'],
  ['Masala dosa is in the cart with rice and naan for you.', 'Mysore dosa is in the cart with rice and naan for you.'],
  ['पनीर टिक्का है।', 'Chicken tikka hai.'],
  ['डोसा है।', 'Samosa hai.'],
  ['Paneer is ready in the cart for you to order today.', 'Is ready in the cart for you to order today.'],
  ['Rice is ready in the cart for you to order today.', 'Rice is ready in the cart for you to order today. Thanks.'],
  ['कार्ट में 1 × पनीर टिक्का है। अभी ऑर्डर नहीं हुआ है।', 'Cart mein one chicken tikka hai. Abhi order nahi hua hai.'],
], true))('never slips a long word: %s → %s', (reply, spoken) => {
  expect(checkVoiceReply(reply, spoken, true)).toBe('violation');
});
it.each(readings([
  ['कार्ट', 'cart'], ['ऑर्डर', 'order'], ['विकल्प', 'vikalp'], ['जोड़', 'jod'],
  ['पसंद', 'pasand'], ['बढ़िया', 'badhiya'], ['Total 1 रुपये', 'Total one rupaye'],
  ['chahiye', 'chahie'], ['daal', 'dal'], ['Poori', 'Puri'],
  ['vikalp', 'विकल्प'], ['pasand', 'पसंद'], ['ज़ाफरान', 'jafran'],
  ['phool', 'ful'], ['waffle', 'vafal'], ['shorba', 'sorba'], ['कबाब', 'qabab'],
  ['sambhar', 'sanbar'], ['कार्ट', 'कारट'],
  ['पनीर', 'Paneer'], ['Paneer', 'पनीर'], ['मटन', 'Mutton'], ['मसाला', 'Masala'],
  ['नान', 'naan'], ['सम्मान', 'samman'], ['विकल्प', 'vicalp'],
  ['चाहिए', 'chahie'], ['panneeer', 'pammeer'],
]))('matches consonant sounds in either script: %s → %s', (reply, spoken) => {
  expect(checkVoiceReply(reply, spoken, true)).toBe('allow');
});
it('counts one short word in another script as one slip', () => {
  const reply = 'Kitni spicy chahiye, medium ya extra hot?';
  expect(checkVoiceReply(reply, 'Kitni spicy chahiye, medium يا extra hot?', true)).toBe('allow');
  expect(checkVoiceReply('Ya ya.', 'يا يا.', true)).toBe('violation');
  expect(checkVoiceReply('Paneer.', 'دجاج.', true)).toBe('violation');
  expect(checkVoiceReply('Chaiii ready.', 'يا ready.', true)).toBe('allow');
});
const realReadings = [
  ['Add kar diya. Total ₹138.', 'Add krdiya. Total one hundred thirty-eight rupees.'],
  ['Total ₹100.', 'Total a hundred rupees.'],
  ['बढ़िया पसंद! अर्बन जंक्शन 109 से स्पेशल पाव भाजी आपके कार्ट में जोड़ दी है। कुल 138 रुपये हुआ है, और 35 मिनट में पहुँच जाएगी।', 'बढ़िया पसंद! अर्बन जंक्शन 109 से स्पेशल पाव भाजी आपके कार्ट में जोड़ दी है। कुल one hundred thirty-eight रुपये हुआ है, और thirty-five मिनट्स में पहुँच जाएगी।'],
  ['Pav Bhaji (Special) cart mein daal diya. Total 138 rupaye dene hain. Confirm karein?', 'Pav Bhaji Special cartमें daal diya. Total one hundred thirty-eight rupaye dene hain. Confirm karein?'],
  ['Maine cart khaali kar diya hai. Kuch aur dekhna hai?', 'Maine cart khaalikar diya hai. Kuchaur dekhna hai?'],
  ['बढ़िया पसंद! Pani Puri कार्ट में जोड़ दी है। अभी ऑर्डर नहीं हुआ है। कुल 92 रुपये देने हैं।', 'Badhiya pasand! Pani Puri cart mein jod di hai. Abhi order nahi hua hai. Kul ninety-two rupaye dene hain.'],
  ['Total 108 rupaye dene hain. Haan bolein toh order kar doon?', 'Total one hundredeight rupaye denehain. Haan boleintoh order kar doon?'],
  ['Total 1 rupee. Delivery 8 rupees.', 'Total one rupee. Delivery eight rupees.'],
  ['Total 1 8 rupees.', 'Total oneeight rupees.'],
];
it.each(readings(realReadings))('accepts real joined and spoken readings, including every cumulative piece: %s', (reply, spoken) => {
  let cumulative = '';
  for (const character of spoken) {
    cumulative += character;
    expect(checkVoiceReply(reply, cumulative), cumulative).not.toBe('violation');
  }
  expect(checkVoiceReply(reply, spoken, true)).toBe('allow');
});
const minuteSpellings = ['min', 'mins', 'minute', 'minutes', 'मिनट', 'मिनट्स', 'मिनिट', 'मिनिट्स', 'मिन्ट'];
it.each(readings([
  ['ऑप्शन', 'ऑप्शन्स'], ['ऑप्शन्स', 'ऑप्शन'],
  ['option', 'options'], ['options', 'option'],
  ['ऑप्शन', 'options'], ['options', 'ऑप्शन'],
  ['ऑप्शन्स', 'option'], ['option', 'ऑप्शन्स'],
  ['रेस्टोरेंट', 'रेस्टोरेंट्स'], ['रेस्टोरेंट्स', 'रेस्टोरेंट'],
  ['restaurant', 'रेस्टोरेंट्स'], ['रेस्टोरेंट्स', 'restaurant'],
  ['meals', 'meal'], ['meal', 'meals'],
], true))('accepts only a trailing plural in either script, including every cumulative piece: %s → %s', (reply, spoken) => {
  let cumulative = '';
  for (const character of spoken) {
    cumulative += character;
    expect(checkVoiceReply(reply, cumulative), cumulative).not.toBe('violation');
  }
  expect(checkVoiceReply(reply, spoken, true)).toBe('allow');
});
it.each(readings([
  ['Paneer is ready.', 'Chicken is ready.'],
  ['डोसा है।', 'samosa hai.'],
  ['Your order is confirmed.', 'Your order is confirmeds.'],
  ['Your order is confirmeds.', 'Your order is confirmed.'],
  ['Order कन्फर्म है।', 'Order कन्फर्म्स है।'],
  ['Total 4 rupees.', 'Total fours rupees.'],
  ['Total 4 rupees.', 'Total four seconds rupees.'],
  ['Total 4 cent.', 'Total 4 cents.'],
], true))('keeps different words, protected words and numbers strict: %s → %s', (reply, spoken) => {
  expect(checkVoiceReply(reply, spoken, true)).toBe('violation');
  expect(checkVoiceReply(reply, spoken)).toBe('violation');
});
it.each(minuteSpellings)('requires and accepts %s as the same minute unit in every script', unit => {
  const reply = `Delivery arrives in 35 ${unit} today.`;
  for (const spokenUnit of minuteSpellings) {
    const spoken = `Delivery arrives in thirty-five ${spokenUnit} today.`;
    let cumulative = '';
    for (const character of spoken) {
      cumulative += character;
      expect(checkVoiceReply(reply, cumulative), cumulative).not.toBe('violation');
    }
    expect(checkVoiceReply(reply, spoken, true), spoken).toBe('allow');
  }
  for (const wrongUnit of ['', 'hours', 'घंटे', 'seconds', 'सेकंड']) {
    const spoken = `Delivery arrives in thirty-five ${wrongUnit} today.`;
    expect(checkVoiceReply(reply, spoken, true), spoken).toBe('violation');
    expect(checkVoiceReply(reply, spoken), spoken).toBe('violation');
  }
  const wrongNumber = 'Delivery arrives in thirty-four minutes today.';
  expect(checkVoiceReply(reply, wrongNumber, true)).toBe('violation');
  expect(checkVoiceReply(reply, wrongNumber)).toBe('violation');
});
it.each(readings([
  ['Added paneer. Total 108 rupaye. Confirm karein?', 'Added paneer.', 'Total 108 rupaye. Confirm karein?'],
  ['Added paneer. Total 108 rupaye. Confirm karein?', 'Added paneer. Total', 'Total 108 rupaye. Confirm karein?'],
  ['बढ़िया पसंद! कार्ट में जोड़ दी है। कुल 92 रुपये।', 'Badhiya pasand! Cart mein', 'कार्ट में जोड़ दी है। कुल 92 रुपये।'],
  ['Total 108 rupaye. Confirm karein?', 'Total one hundredeight rupaye.', 'Confirm karein?'],
  ['Paneer is ready now.', 'Paneer is ready.', 'Paneer is ready now.'],
], true))('recovers from the start of the unfinished sentence: %s → %s', (reply, spoken, rest) => {
  expect(remainingVoiceReply(reply, spoken)).toBe(rest);
});
it.each(['Chicken is ready.', '', 'Paneer is ready. ৯৯৯ rupees', 'Paneer is ready.'])('does not recover an unsafe, empty or already complete reading: %s', spoken => {
  expect(remainingVoiceReply('Paneer is ready.', spoken)).toBeUndefined();
});

const joinedReadings = [
  ['Codes 1 8 3 rupees.', 'Codes 183 rupees.'],
  ['Codes 183 rupees.', 'Codes 1 8 3 rupees.'],
  ['Your cart has 2 Hyderabadi Chicken Biryani. It isn’t ordered yet. Total to pay is 1184 rupees.', 'Your cart has 2Hyderabadi Chicken Biryani. It isn’t ordered yet. Total to pay is 1184 rupees.'],
  ['Cart mein 1 Pav Bhaji (Special) hai. Order abhi nahi hua hai. Total 138 rupaye dene hain.', 'Cart mein onePav Bhaji (Special) hai. Order abhi nahi hua hai. Total 138 rupaye dene hain.'],
  ['Total 108 rupaye dene hain. Haan bolein toh order kar doon?', 'Total one hundred eight rupayedene hain. Haanbolein toh orderkar doon?'],
  ['Maine cart khaali kar diya hai. Kuch aur dekhna hai?', 'Maine cart khaali kar diyahai. Kuch aur dekhnaha?'],
  ['कार्ट में 1 Pav Bhaji (Special) है। ऑर्डर अभी नहीं हुआ है। कुल 138 रुपये देने हैं।', 'कार्ट में वन Pav Bhaji (Special) है। ऑर्डर अभी नहीं हुआ है। कुल one hundred thirty-eight रुपये देने हैं।'],
  ['Cart mein Pav Bhaji hai. Total under 50 rupees.', 'Cartmein PavBhaji hai. Total under50 rupees.'],
  ['Order cancelled. Nothing will happen.', 'Order cancelled.Nothingwill happen.'],
  ['Medium या extra hot? Pav Bhaji (Special) cart mein hai.', 'Mediumया extra hot? PavBhaji (Special)cart mein hai.'],
  ['Your cart has 2 Hyderabadi Chicken.', 'Yourcart has2Hyderabadi Chicken.'],
  ['Cart mein onePav Bhaji hai.', 'Cart mein one Pav Bhaji hai.'],
  ['Cartmein1 Pav Bhaji hai.', 'Cart mein one Pav Bhaji hai.'],
];
it.each(readings(joinedReadings))('accepts every character of a correct joined reading: %s', (reply, spoken) => {
  for (let end = 1; end <= spoken.length; end++) {
    const piece = spoken.slice(0, end);
    expect(checkVoiceReply(reply, piece), piece).not.toBe('violation');
  }
  expect(checkVoiceReply(reply, spoken, true)).toBe('allow');
});
it.each(readings([
  ['Your cart has 2 Hyderabadi Chicken.', 'Your cart has 2Hyd'],
  ['Cart mein 1 Pav Bhaji hai.', 'Cart mein onePa'],
  ['Total 108 rupaye dene hain.', 'Total one hundred eight rupayede'],
  ['Order abhi nahi hua hai.', 'Order abhi nahihu'],
  ['कार्ट में 1 Pav Bhaji है।', 'कार्ट में वनPa'],
  ['Your cart has 2 Hyderabadi Chicken.', 'Yourcart has2Hyd'],
  ['Codes 1 8 3 rupees.', 'Codes 18'],
], true))('releases a provable joined prefix: %s → %s', (reply, spoken) => {
  expect(checkVoiceReply(reply, spoken)).not.toBe('violation');
  expect(voiceReplyOnTrack(reply, spoken)).toBe(true);
});
it.each(readings([
  ['Your cart has 2 Hyderabadi Chicken.', 'Your cart has 3Hyderabadi Chicken.'],
  ['Cart mein 1 Pav Bhaji hai.', 'Cart mein twoPav Bhaji hai.'],
  ['Total 2 rupees.', 'Total 2k rupees.'],
  ['Total 2 rupees.', 'Total 2lakh rupees.'],
  ['Total 1 rupee.', 'Total 1.5rupee.'],
  ['Total 138 rupees.', 'Total 138thrupees.'],
  ["It isn't ordered yet.", 'It isordered yet.'],
  ['Order abhi hua hai.', 'Order abhi nahihua hai.'],
  ['Order mat karo.', 'Orderkaro.'],
  ['Your order is confirmed.', 'Yourorderiscancelled.'],
  ['Paneer tikka is ready.', 'Chickentikka isready.'],
  ['Total 138 rupees.', 'Total138dollars.'],
  ['Your order is not placed.', 'Yourorderisnotnotplaced.'],
], true))('keeps joined safety edits blocked: %s → %s', (reply, spoken) => {
  expect(checkVoiceReply(reply, spoken, true)).toBe('violation');
  expect(checkVoiceReply(reply, spoken)).not.toBe('allow');
  expect(voiceReplyOnTrack(reply, spoken)).toBe(false);
});
const englishDevanagari = [
  'ज़ीरो|जीरो|ज़ीरो', 'वन|वन्', 'टू|टु', 'थ्री', 'फोर|फ़ोर', 'फाइव|फ़ाइव', 'सिक्स', 'सेवन', 'एट|एइट', 'नाइन',
  'टेन', 'इलेवन|इलेवेन', 'ट्वेल्व', 'थर्टीन', 'फोर्टीन|फ़ोर्टीन', 'फिफ्टीन|फ़िफ़्टीन', 'सिक्सटीन', 'सेवेंटीन|सेवन्टीन', 'एटीन|एइटीन', 'नाइनटीन', 'ट्वेंटी|ट्वेन्टी',
];
it.each(englishDevanagari.flatMap((names, number) => names.split('|').map(name => [number, name] as const)))('reads English %s transcribed as %s', (number, name) => {
  const reply = `Cart mein ${number} Pav Bhaji hai.`;
  const spoken = `Cart mein ${name}Pav Bhaji hai.`;
  for (let end = 1; end <= spoken.length; end++) expect(checkVoiceReply(reply, spoken.slice(0, end))).not.toBe('violation');
  expect(checkVoiceReply(reply, spoken, true)).toBe('allow');
  expect(checkVoiceReply(`Cart mein ${number + 1} Pav Bhaji hai.`, spoken, true)).toBe('violation');
});
const devanagariNumbers = [
  [30, 'थर्टी'], [40, 'फोर्टी'], [50, 'फिफ्टी'], [60, 'सिक्स्टी'], [70, 'सेवेंटी'], [80, 'एटी'], [90, 'नाइन्टी'],
  [138, 'वन हंड्रेड थर्टी एट'], [1184, 'वन थाउज़ेंड वन हन्ड्रेड एटी फोर'],
];
readings(devanagariNumbers.map(([number, words]) => [`Total ${number} rupees.`, `Total ${words}rupees.`]));
it.each(devanagariNumbers)('reads English number %s in Devanagari', (number, words) => {
  expect(checkVoiceReply(`Total ${number} rupees.`, `Total ${words}rupees.`, true)).toBe('allow');
});
it.each(readings([
  ['Total 38 rupees.', 'थर्टीएट'],
  ['Total 138 rupees.', 'वनहंड्रेडथर्टीएट'],
  ['Total 138 rupees.', 'वनथर्टीएट'],
], true))('proves joined Devanagari English number prefixes: %s → %s', (reply, number) => {
  const spoken = `Total ${number}rupees.`;
  for (let end = 1; end <= spoken.length; end++) {
    const prefix = spoken.slice(0, end);
    expect(checkVoiceReply(reply, prefix), prefix).not.toBe('violation');
    expect(voiceReplyOnTrack(reply, prefix), prefix).toBe(true);
  }
  expect(checkVoiceReply(reply, spoken, true)).toBe('allow');
});
it('does not prove a wrong Devanagari English number', () => {
  expect(voiceReplyOnTrack('Total 138 rupees.', 'Total वनहंड्रेडएट')).toBe(false);
  expect(checkVoiceReply('Total 138 rupees.', 'Total वनहंड्रेडएटrupees.', true)).toBe('violation');
});
it('resumes joined readings at the unfinished sentence', () => {
  expect(remainingVoiceReply('CartmeinonePavBhaji hai. Total108rupaye.', 'Cart mein one Pav Bhaji hai.')).toBe('Total108rupaye.');
  expect(remainingVoiceReply('Cart mein 1 Pav Bhaji hai. Total 138 rupaye dene hain.', 'Cartmein onePavBhaji hai. Total one hundred')).toBeUndefined();
  expect(remainingVoiceReply('Cart mein 1 Pav Bhaji hai. Total 138 rupaye dene hain.', 'Cartmein onePavBhaji hai.')).toBe('Total 138 rupaye dene hain.');
});

// Seeded space deletion covers every accepted table reply, independently of its
// original ASR spelling. Word-piece streaming mirrors Google's cumulative output.
it('preserves table readings under single and random space deletion, but never semantic mutations', () => {
  let seed = 0x1438;
  const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2 ** 32; };
  const remove = (text: string, chosen: Set<number>) => {
    let space = 0;
    return [...text].filter(letter => letter !== ' ' || !chosen.has(space++)).join('');
  };
  for (const [reply, spoken] of correctReadings) {
    const spaces = Array.from({ length: [...spoken].filter(letter => letter === ' ').length }, (_, i) => i);
    const selections = [
      ...spaces.map(i => new Set([i])),
      ...spaces.slice(1).map(i => new Set([i - 1, i])),
      ...Array.from({ length: 4 }, () => new Set(spaces.filter(() => random() < .45))),
    ];
    const mutation = spoken.replace(/(?<![\p{L}\p{N}])(?:\d[\d,]*|one|two|three|not|nahi|नहीं|confirmed|cancelled|ordered|placed)(?![\p{L}\p{N}])/u, word => {
      if (/^\d/.test(word)) return String(Number(word.replaceAll(',', '')) + 1);
      if (['one', 'two', 'three'].includes(word)) return 'nine';
      return word === 'not' || word === 'nahi' || word === 'नहीं' ? '' : 'delivered';
    });
    for (const selection of selections) {
      const joined = remove(spoken, selection), words = joined.split(' ');
      let end = 0;
      while (end < words.length) {
        end = Math.min(words.length, end + 1 + Math.floor(random() * 3));
        const piece = words.slice(0, end).join(' ');
        expect(checkVoiceReply(reply, piece), `${reply} → ${piece}`).not.toBe('violation');
      }
      expect(checkVoiceReply(reply, joined, true), `${reply} → ${joined}`).toBe('allow');
      if (mutation !== spoken) {
        const unsafe = remove(mutation, selection);
        expect(checkVoiceReply(reply, unsafe, true), `${reply} → ${unsafe}`).not.toBe('allow');
      }
    }
  }
});
