import type { OrderOut } from '@/core/schemas';
import { readAnswer } from './confirm';
import type { PendingQuestion } from './questions';

const starts = {
  'replace-cart': ['replace', 'swap', 'switch', 'badal do', 'badal dijiye', 'purana hata do', 'cart khaali karo', 'cart khali karo', 'clear the cart', 'हटा दो', 'बदल दो'],
  'cancel-order': ['cancel', 'stop', 'order cancel kar do', 'order rok do', 'order rok dijiye', 'rok do', 'ऑर्डर रोक दो', 'ऑर्डर रद्द करो', 'रद्द कर दो', 'रद्द करो', 'रोक दो'],
};
const fillers = new Set(`the my this that it existing current cart items them with from at to instead and please now immediately old all order i would like want get me
  purana purane isko ise yeh ye ka ki ke se ko kar do dijiye karo mujhe chahiye
  कार्ट पुराना पुराने यह ये इसे इसको ऑर्डर को से में और कर दो दीजिए करो अभी कृपया मुझे चाहिए`.split(/\s+/));
const blockers = new Set("no not never don't dont cannot can't if unless only provided whether or but nahi nahin na mat agar jab kya kyun kaise नहीं नही मत ना अगर यदि क्या क्यों कैसे या लेकिन".split(' '));

function words(text: string): string {
  return text.normalize('NFKC').toLowerCase().replaceAll('’', "'")
    .replace(/[^\p{L}\p{M}\p{N}']/gu, ' ').trim().replace(/\s+/g, ' ');
}

/** Broader directives are only answers to these waiting decisions, never checkout consent. */
export function readQuestionAnswer(text: string, pending: PendingQuestion, order: OrderOut | null): ReturnType<typeof readAnswer> {
  const value = words(text);
  const start = starts[pending.kind].find(phrase => value === phrase || value.startsWith(`${phrase} `));
  if (start && !/[?？؟﹖]/u.test(text) && !value.split(' ').some(word => blockers.has(word))) {
    const names = pending.kind === 'replace-cart'
      ? [pending.dish.dish.name, pending.dish.restaurant.name]
      : order?.id === pending.orderId ? [order.id, ...order.items.map(item => item.name)] : [];
    let rest = ` ${value.slice(start.length).trim()} `;
    for (const name of names.map(words).sort((a, b) => b.length - a.length)) {
      rest = rest.replaceAll(` ${name} `, ' ');
    }
    // Unknown words (including other dishes, restaurants or quantities) remain a new request.
    if (rest.trim().split(/\s+/).every(word => !word || fillers.has(word))) return 'yes';
  }
  return readAnswer(text);
}
