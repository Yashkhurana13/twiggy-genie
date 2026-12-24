import { expect, it } from 'vitest';
import { basicParse } from '@/genie/basic-parse';

it.each(['mera order kahan hai?', 'mera order kab aayega?', 'kahan hai?', 'kab aayega?', 'मेरा ऑर्डर कहाँ है?', 'मेरा ऑर्डर कब आएगा?'])('tracks rather than searching for %s', text => {
  expect(basicParse(text).intent).toBe('track');
});
it.each(['order rok do', 'mera order rok do', 'ऑर्डर रोक दो', 'मेरा ऑर्डर रद्द करो'])('recognises the explicit cancellation %s', text => {
  expect(basicParse(text).intent).toBe('cancel');
});
it.each(['cart dikhao', 'mera cart dikhao', 'कार्ट दिखाओ', 'मेरा कार्ट दिखाओ'])('shows the cart for %s', text => {
  expect(basicParse(text).intent).toBe('view_cart');
});
it.each(['tum choose karo', 'kuch bhi', 'तुम चुनो', 'कुछ भी'])('understands %s as permission to choose', text => {
  expect(basicParse(text)).toMatchObject({ intent: 'search', choice: 'any' });
  expect(basicParse(text).query).toBeUndefined();
});
