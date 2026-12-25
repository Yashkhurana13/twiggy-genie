import { readLimits, readPrices } from './limits';
import { sanitiseMessage } from './sanitise';

export type BasicRequest = {
  query?: string;
  cuisine?: string;
  min_spice?: number;
  max_spice?: number;
  max_price?: number;
  max_eta_minutes?: number;
  quantity?: number; // Absolute quantity; zero removes the item.
  quantity_delta?: number; // Relative change; positive adds, negative subtracts.
  replace_query?: string; // Existing item to replace; query describes its replacement.
  choice?: 1 | 2 | 3 | 'cheapest' | 'fastest' | 'any';
  intent: 'search' | 'clarify' | 'change_cart' | 'choose' | 'track' | 'cancel' | 'view_cart' | 'chat';
};

const cuisines = ['South Indian', 'North Indian', 'Chinese', 'Biryani', 'Street Food', 'Healthy', 'Desserts', 'Seafood'];
const numbers: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20,
  ek: 1, do: 2, teen: 3, chaar: 4, char: 4, paanch: 5, 'एक': 1, 'दो': 2, 'तीन': 3, 'चार': 4, 'पाँच': 5, 'बीस': 20,
};
const ordinalChoices: Record<string, 1 | 2 | 3> = { first: 1, second: 2, third: 3, '1': 1, '2': 2, '3': 3 };

const commandAliases: Record<string, string[]> = {
  'track order': ['mera order kahan hai', 'order kahan hai', 'kahan hai', 'kab aayega', 'mera order kab aayega', 'order kab aayega', 'मेरा ऑर्डर कहाँ है', 'ऑर्डर कहाँ है', 'कहाँ है', 'कब आएगा', 'मेरा ऑर्डर कब आएगा', 'ऑर्डर कब आएगा'],
  'cancel order': ['order rok do', 'mera order rok do', 'yeh order rok do', 'ऑर्डर रोक दो', 'मेरा ऑर्डर रद्द करो', 'ऑर्डर रद्द करो', 'ऑर्डर रद्द करें'],
  'view cart': ['cart dikhao', 'mera cart dikhao', 'कार्ट दिखाओ', 'मेरा कार्ट दिखाओ'],
  'you choose': ['surprise me', 'anything', 'tum choose karo', 'kuch bhi', 'kuch bhi chalega', 'तुम चुनो', 'कुछ भी', 'कुछ भी चलेगा', 'आप चुन लें'],
};

function readQuantity(text: string): number | undefined {
  text = text.replace(/[०-९]/gu, digit => String(digit.charCodeAt(0) - 0x0966));
  const count = `(?:\\d+|${Object.keys(numbers).join('|')})(?![\\p{L}\\p{M}\\p{N}])`;
  const match = text.match(new RegExp(`^(?:(?:order|get me|i want|please)\\s+)?(${count})`, 'u')) ??
    text.match(new RegExp(`\\b(?:for|make it|make that)\\s+(${count})`, 'u')) ??
    text.match(new RegExp(`(?<![\\p{L}\\p{M}\\p{N}.,+-])(${count})\\s+(?=plates?\\b|portions?\\b|प्लेट)`, 'u'));
  const tail = match ? text.slice((match.index ?? 0) + match[0].length) : '';
  if (/^[.,]/.test(tail)) return undefined;
  if (/^\s*(minutes?|mins?|hours?|hrs?|rupees|rupaye|people|persons?|guests?|log|se kam|ke andar|tak|se (?:zyada|jyada))\b|^\s*(?:लोग|व्यक्ति|मेहमान)/u.test(tail)) {
    return undefined;
  }
  if (match?.[1] === 'do' && /^\s+(?:you|we|they|it|not)\b/.test(tail)) return undefined;
  return match ? (numbers[match[1]] ?? Number(match[1])) : undefined;
}

function readChoice(text: string): BasicRequest['choice'] {
  if (/\b(you choose|whatever they recommend|anything you recommend)\b/.test(text)) return 'any';
  if (/\b(cheaper|cheapest) one\b|\bsasta wala\b/.test(text)) return 'cheapest';
  if (/\b(faster|fastest) one\b/.test(text)) return 'fastest';
  const match = text.match(/^(?:the |option )?(first|second|third|1|2|3)(?: one)?[.!]?$/);
  return match ? ordinalChoices[match[1]] : undefined;
}

function readQuery(text: string, cuisine?: string, diet?: string): string | undefined {
  let query = text.replace(/^(?:order(?: from)?|get me|i want|i would like|please get me|i am|i['’]m)\s+/, '');
  query = query.split(/[,;]|₹|\b(?:under|below|within|budget|without|no|bina|allergic|allergy|avoid|exclude|that|for|whatever)\b/u)[0];
  query = query.replace(/(?:\bin\s+)?\d+\s*(?:minutes?|mins?|hours?|hrs?)\s*(?:ke andar|mein)?/g, ' ');
  query = query.replace(/\d[\d,]*(?:\.\d+)?\s*k?\s*(?:(?:rupees|rupaye)\s*)?(?:ke andar|se kam|tak|se (?:zyada|jyada) nahi)\b/g, ' ');
  query = query.replace(/^\d+\s+(?:(?:plates?|portions?)\s+)?/, '');
  query = query.replace(/\b(?:not spicy|very spicy|spicy|mild|teekha|kuch|meetha|something nice|something|anything|food|please|hello|hi|a|an)\b/g, ' ');
  if (diet) {
    query = query.replace(/\b(?:vegetarian|pure veg|veg|jain)\b/g, ' ');
    query = query.replace(/शाकाहारी|खाना/gu, ' ');
  }
  if (cuisine && cuisine !== 'Biryani') query = query.replace(cuisine.toLowerCase(), ' ');
  query = query.replace(/[.!?]/g, '').replace(/\s+/g, ' ').trim();
  return query || undefined;
}

export function basicParse(text: string): BasicRequest {
  let clean = sanitiseMessage(text).toLowerCase().replace(/\s+/g, ' ');
  const phrase = clean.replace(/[.!?।]+$/u, '').trim();
  clean = Object.entries(commandAliases).find(([, aliases]) => aliases.includes(phrase))?.[0] ?? clean;
  if (/^(hi|hello|thanks)[.!?]*$/.test(clean)) return { intent: 'chat' };
  clean = clean.replace(/^(hi|hello)(?:\s*,\s*|\s+)/, '');
  if (/^(?:track|where is) (?:my )?order[.!?]?$/.test(clean)) return { intent: 'track' };
  if (/^(?:please )?cancel (?:my |the )?order[.!]?$/.test(clean)) return { intent: 'cancel' };
  if (/^(?:show|view) (?:my |the )?cart[.!?]?$/.test(clean)) return { intent: 'view_cart' };
  if (/^add one more[.!]?$/.test(clean)) return { intent: 'change_cart', quantity_delta: 1 };
  const remove = clean.match(/^remove (?:the )?(.+?)[.!]?$/);
  if (remove) return { intent: 'change_cart', quantity: 0, query: remove[1] };
  const swap = clean.match(/^swap (?:the )?(.+?) for something less spicy[.!]?$/);
  if (swap) return { intent: 'change_cart', replace_query: swap[1], max_spice: 2 };

  const result: BasicRequest = { intent: 'search' };
  const limits = readLimits(clean);
  const prices = readPrices(clean);
  const cuisine = cuisines.find((name) => new RegExp(`\\b${name.toLowerCase()}\\b`).test(clean)) ??
    (/\bmeetha\b/.test(clean) ? 'Desserts' : undefined);
  const quantity = readQuantity(clean);
  const choice = readChoice(clean);
  const time = clean.match(/\b(\d+)\s*(minutes?|mins?|hours?|hrs?)\b/);
  if (cuisine) result.cuisine = cuisine;
  if (quantity !== undefined) result.quantity = quantity;
  if (choice !== undefined) result.choice = choice;
  const maxPrice = prices.max_price ?? prices.max_total;
  if (maxPrice !== undefined) result.max_price = maxPrice;
  if (time) result.max_eta_minutes = Number(time[1]) * (/^(hour|hr)/.test(time[2]) ? 60 : 1);
  if (/\b(not spicy|mild|less spicy)\b/.test(clean)) result.max_spice = 1;
  else if (/\bvery spicy\b/.test(clean)) result.min_spice = 4;
  else if (/\b(spicy|teekha)\b/.test(clean)) result.min_spice = 3;

  const query = readQuery(clean, cuisine, limits.diet);
  if (query) result.query = query;
  if (/^make (?:it|that)\b/.test(clean)) {
    delete result.query;
    result.intent = 'change_cart';
  } else if (choice && choice !== 'any') {
    delete result.query;
    delete result.quantity;
    result.intent = 'choose';
  } else if (!query && !cuisine && !choice && !time && result.min_spice === undefined &&
    result.max_spice === undefined && result.max_price === undefined && !Object.keys(limits).length) {
    result.intent = 'clarify';
  }
  if (choice === 'any' && clean === 'you choose') delete result.query;
  return result;
}
