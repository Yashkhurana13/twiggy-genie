import type { RecentMessage, SavedDish } from './conversation';
import dishData from '../../data/dishes.json';
import restaurantData from '../../data/restaurants.json';
import { containsName, foodRequestText, knownSearchName, normalName } from './food-names';
import { foodCategory, matchesCategory } from '@/core/food-categories';
import { basicParse } from './basic-parse';
import { requestedSearchName } from './search-reply';
import { readPrices } from './limits';

const dishNames = [...new Set(dishData.flatMap(({ name }) => [name, name.replace(/\s*\([^)]*\)\s*$/, '')]))].sort((a, b) => b.length - a.length);
const restaurantNames = [...new Set(restaurantData.map(({ name }) => name))].sort((a, b) => b.length - a.length);
const cuisines: Record<string, string[]> = {
  'South Indian': ['south indian', 'साउथ इंडियन', 'दक्षिण भारतीय'],
  'North Indian': ['north indian', 'नॉर्थ इंडियन', 'उत्तर भारतीय'],
  Chinese: ['chinese', 'चाइनीज़', 'चाइनीज', 'चाइनीज़', 'चाइनीस'],
  Biryani: ['biryani', 'biriyani', 'बिरयानी'],
  'Street Food': ['street food', 'स्ट्रीट फूड'],
  Healthy: ['healthy', 'हेल्दी'], Seafood: ['seafood', 'सीफूड'],
  Desserts: ['dessert', 'desserts', 'sweet', 'sweets', 'meetha', 'mithai', 'मीठा', 'मीठी', 'मिठाई', 'डेज़र्ट'],
};

function outsideNames(text: string): string {
  let remaining = normalName(text);
  for (const name of [...dishNames, ...restaurantNames].sort((a, b) => b.length - a.length)) remaining = remaining.replaceAll(normalName(name), ' ');
  return remaining;
}

export function requestedCuisine(text: string): string | undefined {
  const remaining = outsideNames(text);
  return Object.keys(cuisines).find(cuisine => cuisines[cuisine].some(alias => remaining.includes(normalName(alias))));
}

/** Recover the customer's spelling and only the named food/restaurant words. */
export function requestedFood(text: string) {
  text = foodRequestText(text);
  const tokens = [...text.matchAll(/[\p{L}\p{M}\p{N}]+/gu)];
  const mention = (names: string[]) => {
    for (const name of names) {
      const count = name.match(/[\p{L}\p{M}\p{N}]+/gu)!.length;
      for (let i = 0; i <= tokens.length - count; i++) {
        const raw = text.slice(tokens[i].index, tokens[i + count - 1].index! + tokens[i + count - 1][0].length);
        if (normalName(raw) === normalName(name)) return raw;
      }
    }
  };
  const restaurant = mention(restaurantNames);
  const categoryName = requestedSearchName(text);
  const category = foodCategory(categoryName ?? '');
  if (category) return { name: requestedCuisine(text) ?? categoryName!, query: category, category, dish: undefined, restaurant, cuisine: undefined };
  let dish = mention(dishNames.filter(name => !restaurant || !normalName(restaurant).includes(normalName(name))));
  const cuisine = requestedCuisine(text);
  const parsed = requestedSearchName(basicParse(text).query ?? '');
  const ordering = /(?<![\p{L}\p{M}])(?:order(?!\s+from\b)|get me|i want|i need|i would like|i['’]d (?:like|love)|can i have|find|search for|show me|suggest|recommend|mujhe|मुझे)(?![\p{L}\p{M}])/iu.test(text)
    || /(?<![\p{L}\p{M}])(?:khana|khaana|khane|khilao|khila|chahiye|खाना|खाने|चाहिए)(?![\p{L}\p{M}])/u.test(text);
  if (!dish && !restaurant && parsed && (knownSearchName(parsed) || (ordering && !cuisine))
    && (!cuisine || !cuisines[cuisine].some(alias => normalName(parsed) === normalName(alias)))) dish = mention([parsed]) ?? parsed;
  return dish ? { name: dish, query: dish + (restaurant ? ` from ${restaurant}` : ''), dish, restaurant, cuisine: undefined, category: undefined }
    : cuisine ? { name: cuisine, query: cuisine, dish: undefined, restaurant, cuisine, category: undefined } : null;
}

export function matchesRequestedFood(row: SavedDish, request: NonNullable<ReturnType<typeof requestedFood>>): boolean {
  return (!request.restaurant || containsName(row.restaurant.name, request.restaurant))
    && (request.category ? matchesCategory(row.dish.name, request.category) : request.dish ? containsName(row.dish.name, request.dish) : containsName(row.restaurant.cuisine, request.cuisine!));
}

const spice = new Set('spice spicy spicier spiciest hot mild milder mildest bland teekha teekhi teekhe tikha tikhi chatpata chatpati halka halki light masaledar मसालेदार तीखा तीखी तीखे हल्का हल्की फीका कमतीखा'.split(' '));
const time = new Set('time minute minutes min mins hour hours hr hrs hurry quick quickly fast faster fastest soon asap rush urgent now early jaldi fatafat turant abhi जल्दी फटाफट तुरंत अभी मिनट घंटे घंटा समय'.split(' '));
const rating = new Set('best top rated rating ratings highest good great excellent accha achha acha achhi acchi badhiya badiya अच्छा अच्छी अच्छे बढ़िया बेहतरीन रेटिंग टॉप'.split(' '));
const supportedBy = { min_spice: spice, max_spice: spice, max_eta_minutes: time, min_rating: rating };

/** Provider examples, assistant replies and tool data cannot supply a user's preference. */
export function dropInventedFilters(args: Record<string, unknown>, messages: RecentMessage[]): void {
  const words = new Set(messages.filter(message => message.role === 'user').flatMap(message => message.text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{M}]+/gu) ?? []));
  for (const [field, evidence] of Object.entries(supportedBy)) {
    if (![...evidence].some(word => words.has(word))) delete args[field];
  }
  if (typeof args.cuisine === 'string' && !messages.some(message => message.role === 'user'
    && (normalName(requestedCuisine(message.text) ?? '') === normalName(String(args.cuisine)) || outsideNames(message.text).includes(normalName(String(args.cuisine)))))) delete args.cuisine;
}

export function inventedLimit(text: string, messages: RecentMessage[], defaultBudget: number | null): boolean {
  const claims = [...text.matchAll(/(?:\byour|\baapki?|\baapke|आपकी|आपके|आपका)\s+(cuisine|पकवान|budget|बजट|price|कीमत|spice(?: level)?|teekhapan|तीखापन|rating|रेटिंग|delivery time|डिलीवरी का समय)(?:\s+(?:ki|की))?\s+(?:limits?|restrictions?|सीमा)/giu)];
  if (!claims.length) return false;
  const users = messages.filter(message => message.role === 'user');
  const allowed: Record<string, unknown> = { min_spice: 1, min_rating: 1, max_eta_minutes: 1 };
  dropInventedFilters(allowed, users);
  return claims.some(([, kind]) => {
    if (/cuisine|पकवान/i.test(kind)) return !users.some(message => requestedCuisine(message.text));
    if (/budget|बजट|price|कीमत/i.test(kind)) return defaultBudget === null && !users.some(message => Object.keys(readPrices(message.text)).length);
    const field = /rating|रेटिंग/i.test(kind) ? 'min_rating' : /time|समय/i.test(kind) ? 'max_eta_minutes' : 'min_spice';
    return !Object.hasOwn(allowed, field);
  });
}
