import { describe, expect, it } from 'vitest';
import { speechText } from '@/voice/speech-text';
import type { GenieEvent } from '@/genie/events';
import { cart, dish, order, restaurant } from '../components/fixtures';

const option = { dish: { ...dish, name: 'Masala Dosa', price: 272 }, restaurant, eta_minutes: 25, reason: 'Popular' };
const preview = { ...cart, total: 272, address: 'Private Home 123', confirmation_id: 'confirmation-secret', expires_at: '2027-01-01', needs_acknowledgement: false, reasons: [] };

describe('speech for one Genie turn', () => {
  it.each([
    ['₹92,', '92 rupees,'], ['₹1,250,', '1250 rupees,'], ['₹92.50,', '92.50 rupees,'],
  ])('preserves punctuation after the currency amount %s', (amount, spoken) => {
    expect(speechText([{ type: 'text', text: `Total ${amount} delivery in 22 minutes` }], 'english'))
      .toBe(`Total ${spoken} delivery in 22 minutes`);
  });

  it.each([
    ['english', 'This is a complete description of the food and its preparation', '.', 'Total to pay is 272 rupees.', 'Please tap the Confirm button.'],
    ['hinglish', 'Yeh khana aur uski taiyari ke baare mein poori jaankari hai', '.', 'Total 272 rupaye dene hain.', 'Confirm button tap karein.'],
    ['hindi', 'यह खाने और उसकी तैयारी के बारे में पूरी जानकारी वाला वाक्य है', '।', 'कुल 272 रुपये देने हैं।', 'पुष्टि के लिए बटन दबाएँ।'],
  ] as const)('reserves required bill endings before cutting three long sentences in %s', (language, phrase, mark, total, tap) => {
    const first = `${phrase} ${phrase}${mark}`;
    const second = `${Array.from({ length: 9 }, () => phrase).join(' ')}${mark}`;
    for (const [stage, ending] of [['first', total], ['second', tap]] as const) {
      for (const alreadyInText of [false, true]) {
        const third = alreadyInText ? ending : `${phrase} ${phrase} ${phrase}${mark}`;
        const spoken = speechText([
          { type: 'text', text: `${first} ${second} ${third}` },
          { type: 'preview', preview, stage, bill: 'bill-secret' },
        ], language);
        expect(spoken.length).toBeLessThanOrEqual(600);
        expect(spoken).toBe(`${first} ${ending}`);
      }
    }
  });
  it('does not mistake a decimal point for a sentence end while reserving the total', () => {
    const first = 'Here is the food you chose.';
    const second = `${'More details '.repeat(25)}₹92.50 ${'other details '.repeat(40)}.`;
    expect(speechText([
      { type: 'text', text: `${first} ${second} Please review your bill.` },
      { type: 'preview', preview, stage: 'first', bill: 'bill-secret' },
    ], 'english')).toBe(`${first} Total to pay is 272 rupees.`);
  });
  it.each([
    ['english', 'One', 'Two', 'Three', 'rupees'],
    ['hinglish', 'Ek', 'Do', 'Teen', 'rupaye'],
    ['hindi', 'एक', 'दो', 'तीन', 'रुपये'],
  ] as const)('reads text, questions and ordered dish prices in %s', (language, one, two, three, currency) => {
    const events: GenieEvent[] = [
      { type: 'text', text: '🍛 **Try this** for ₹272.' },
      { type: 'options', options: [option, { ...option, dish: { ...option.dish, id: 'D0002', name: 'Idli', price: 100 } }, { ...option, dish: { ...option.dish, id: 'D0003', name: 'Paneer', price: 200 } }] },
      { type: 'question', question: 'Which one?', choices: [] },
    ];
    expect(speechText(events, language)).toBe(`Try this for 272 ${currency}. Which one? ${one}, Masala Dosa, 272 ${currency}. ${two}, Idli, 100 ${currency}. ${three}, Paneer, 200 ${currency}.`);
  });

  it('does not repeat a question, option price or total already spoken in text', () => {
    const events: GenieEvent[] = [
      { type: 'text', text: 'Masala Dosa costs ₹272. Which one? Total to pay is ₹272.' },
      { type: 'question', question: 'Which one?', choices: [] },
      { type: 'options', options: [option] },
      { type: 'preview', preview, stage: 'first', bill: 'bill-secret' },
    ];
    expect(speechText(events, 'english')).toBe('Masala Dosa costs 272 rupees. Which one? Total to pay is 272 rupees.');
  });

  it.each([
    ['english', 'Total to pay is 272 rupees.', 'Please tap the Confirm button.'],
    ['hinglish', 'Total 272 rupaye dene hain.', 'Confirm button tap karein.'],
    ['hindi', 'कुल 272 रुपये देने हैं।', 'पुष्टि के लिए बटन दबाएँ।'],
  ] as const)('reads only the safe preview summary in %s', (language, first, second) => {
    expect(speechText([{ type: 'preview', preview, stage: 'first', bill: 'bill-secret' }], language)).toBe(first);
    expect(speechText([{ type: 'preview', preview, stage: 'second', bill: 'bill-secret' }], language)).toBe(second);
  });

  it('does not repeat a second-stage button instruction', () => {
    expect(speechText([{ type: 'text', text: 'Please confirm again using the button.' }, { type: 'preview', preview, stage: 'second', bill: 'bill-secret' }], 'english')).toBe('Please confirm again using the button.');
  });

  it('still gives a second-stage tap instruction when prose only mentions a button', () => {
    expect(speechText([{ type: 'text', text: 'The button is below.' }, { type: 'preview', preview, stage: 'second', bill: 'bill-secret' }], 'english')).toBe('The button is below. Please tap the Confirm button.');
  });

  it('removes URLs, markdown, emoji, ids and the preview address even inside prose', () => {
    const events: GenieEvent[] = [
      { type: 'tool_start', id: 'tool-private', label: 'Never read this' },
      { type: 'error', message: 'Secret error' },
      { type: 'text', text: '### **Try** [dosa](https://food.test/menu). 🍽️ D0001 R1 confirmation-secret bill-secret 123e4567-e89b-12d3-a456-426614174000 https://food.test/private' },
      { type: 'text', text: 'Delivery to Private Home 123.' },
      { type: 'preview', preview, stage: 'first', bill: 'bill-secret' },
    ];
    expect(speechText(events, 'english')).toBe('Try dosa. Total to pay is 272 rupees.');
    expect(speechText([{ type: 'error', message: 'Do not speak' }], 'english')).toBe('');
  });

  it('caps speech at 600 characters at a sentence end', () => {
    const text = speechText([{ type: 'text', text: Array.from({ length: 80 }, (_, i) => `Complete sentence number ${i}.`).join(' ') }], 'english');
    expect(text.length).toBeGreaterThan(500); expect(text.length).toBeLessThanOrEqual(600); expect(text).toMatch(/[.!?।]$/u);
    const long = speechText([{ type: 'text', text: 'A very long reply '.repeat(80) }], 'english');
    expect(long.length).toBeLessThanOrEqual(600); expect(long).toMatch(/[.!?।]$/u);
  });

  it('preserves distinct Hindi words when they differ only in vowel marks', () => {
    expect(speechText([{ type: 'text', text: 'दाल। दिल।' }], 'hindi')).toBe('दाल। दिल।');
  });

  it('drops flag emoji, list markup, and ids from order and tool metadata', () => {
    const events: GenieEvent[] = [
      { type: 'tool_start', id: 'tool-secret', label: 'Never spoken' },
      { type: 'order', order: { ...order, id: 'order-secret' } },
      { type: 'text', text: '- **Dosa** 🇮🇳. order-secret tool-secret' },
    ];
    expect(speechText(events, 'english')).toBe('Dosa.');
  });
});


it.each([
  ['english', 'Your cart has 1 × Pav Bhaji (Special), 2 × Idli.', 'Your cart has 1 Pav Bhaji (Special), 2 Idli.'],
  ['hinglish', 'Cart mein 1×Pav Bhaji (Special) hai.', 'Cart mein 1 Pav Bhaji (Special) hai.'],
  ['hindi', 'कार्ट में १ × पाव भाजी है।', 'कार्ट में १ पाव भाजी है।'],
  ['english', '2 × 3 is 6. Pav × Bhaji. × Idli. 1 ×.', '2 × 3 is 6. Pav × Bhaji. × Idli. 1 ×.'],
] as const)('speaks the quantity and name without the cart separator in %s: %s', (language, text, expected) => {
  expect(speechText([{ type: 'text', text }], language)).toBe(expected);
});
