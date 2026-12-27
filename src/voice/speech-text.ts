import type { GenieEvent } from '@/genie/events';
import type { ReplyLanguage } from '@/genie/prompt';

const copy = {
  english: { currency: 'rupees', numbers: ['One', 'Two', 'Three'], total: (n: number) => `Total to pay is ${n} rupees.`, tap: 'Please tap the Confirm button.' },
  hinglish: { currency: 'rupaye', numbers: ['Ek', 'Do', 'Teen'], total: (n: number) => `Total ${n} rupaye dene hain.`, tap: 'Confirm button tap karein.' },
  hindi: { currency: 'रुपये', numbers: ['एक', 'दो', 'तीन'], total: (n: number) => `कुल ${n} रुपये देने हैं।`, tap: 'पुष्टि के लिए बटन दबाएँ।' },
};
const normal = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
const sentences = (text: string) => text.match(/(?:[^.!?।]|(?<=\d)\.(?=\d))+[.!?।]?/gu)?.map(s => s.trim()).filter(Boolean) ?? [];

/** Speak only checked, visible reply events; commerce payloads are never prose. */
export function speechText(events: readonly GenieEvent[], language: ReplyLanguage): string {
  const lines = copy[language];
  const secrets = new Set<string>();
  const addresses: string[] = [];
  for (const event of events) {
    if (event.type === 'tool_start' || event.type === 'tool_end') secrets.add(event.id);
    if (event.type === 'order') {
      secrets.add(event.order.id); secrets.add(event.order.restaurant.id);
      for (const item of event.order.items) secrets.add(item.dish_id);
    }
    if (event.type === 'cart') {
      if (event.cart.restaurant) secrets.add(event.cart.restaurant.id);
      for (const item of event.cart.items) secrets.add(item.dish.id);
    }
    if (event.type === 'options') for (const { dish, restaurant } of event.options) {
      secrets.add(dish.id); secrets.add(dish.restaurant_id); secrets.add(restaurant.id);
    }
    if (event.type === 'preview') {
      secrets.add(event.bill); secrets.add(event.preview.confirmation_id);
      if (event.preview.restaurant) secrets.add(event.preview.restaurant.id);
      for (const item of event.preview.items) secrets.add(item.dish.id);
      if (event.preview.address) addresses.push(event.preview.address);
    }
  }
  const clean = (value: string) => {
    let text = value.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/https?:\/\/\S+|www\.\S+/gi, '')
      .replace(/₹\s*(\d+(?:,\d+)*(?:\.\d+)?)/gu, (_, amount: string) => `${amount.replaceAll(',', '')} ${lines.currency}`)
      .replace(/(\p{N})\s*×\s*(?=\p{L})/gu, '$1 ')
      .replace(/[\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}\uFE0F\u200D\u20E3]/gu, '')
      .replace(/\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b|\b[DR]\d{1,10}\b/gi, '')
      .replace(/^\s*(?:[-+•]|\d+[.)])\s+/gm, '').replace(/[`*_#>~]|\p{Cc}/gu, ' ');
    for (const secret of secrets) if (secret) {
      const escaped = secret.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      text = text.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'gu'), '');
    }
    text = sentences(text).filter(sentence => !addresses.some(address => sentence.includes(address))).join(' ');
    return text.replace(/\s+/g, ' ').replace(/\s+([,.!?।])/gu, '$1').trim();
  };
  const spoken: string[] = [];
  const seen = new Set<string>();
  const add = (value: string) => {
    for (const sentence of sentences(clean(value))) {
      const key = normal(sentence);
      if (!key || seen.has(key)) continue;
      seen.add(key); spoken.push(sentence);
    }
  };
  for (const event of events) {
    if (event.type === 'text') add(event.text);
    if (event.type === 'question') add(event.question);
  }
  for (const event of events) if (event.type === 'options') {
    event.options.forEach(({ dish }, index) => {
      const name = clean(dish.name);
      if (spoken.some(sentence => normal(sentence).includes(normal(name)) && sentence.includes(`${dish.price} ${lines.currency}`))) return;
      add(`${lines.numbers[index] ?? index + 1}, ${name}, ${dish.price} ${lines.currency}.`);
    });
  }
  // Only the latest preview can still be acted on if a turn renews the bill.
  const preview = events.filter(event => event.type === 'preview').at(-1);
  let requiredEnding = '';
  if (preview?.stage === 'first') {
    const amount = `${preview.preview.total} ${lines.currency}`;
    requiredEnding = spoken.find(sentence => sentence.includes(amount) && /\btotal\b|कुल/iu.test(sentence)) ?? lines.total(preview.preview.total);
  } else if (preview?.stage === 'second') {
    requiredEnding = spoken.find(sentence => /\b(?:tap|press|click|use|using)\b.*\bbutton\b|\bbutton\b.*\b(?:tap|press|click)\b|बटन.*(?:दबा|टैप)/iu.test(sentence)) ?? lines.tap;
  }
  if (requiredEnding) add(requiredEnding);
  const text = spoken.join(' ');
  if (text.length <= 600) return text;
  // Use the concise checked ending even if the original total/instruction was in long prose.
  const ending = preview?.stage === 'first' ? lines.total(preview.preview.total) : preview?.stage === 'second' ? lines.tap : '';
  const budget = 600 - (ending ? ending.length + 1 : 0);
  const body = spoken.filter(sentence => sentence !== requiredEnding).join(' ');
  let shortened = '';
  for (const sentence of sentences(body)) {
    const next = [shortened, sentence].filter(Boolean).join(' ');
    if (!/[.!?।]$/u.test(sentence) || next.length > budget) break;
    shortened = next;
  }
  if (!shortened && !ending) shortened = body.slice(0, budget - 1).replace(/\s+\S*$/u, '').replace(/[\uD800-\uDBFF]$/u, '') + '.';
  return [shortened, ending].filter(Boolean).join(' ');
}
