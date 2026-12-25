import type { CartOut, DishOut, OrderOut, RestaurantOut } from '@/core/schemas';
import dishData from '../../data/dishes.json';
import restaurantData from '../../data/restaurants.json';
import { SKILLS } from './skills';

type DishFact = Pick<DishOut, 'name' | 'price'>;
/** Build these facts from successful public tool results, the current cart, the latest order and user messages. */
export type KnownFacts = {
  dishes: readonly DishFact[];
  restaurants: readonly Pick<RestaurantOut, 'name'>[];
  cart: {
    restaurant: Pick<RestaurantOut, 'name'> | null;
    items: readonly { dish: DishFact; quantity: number; line_total: number }[];
    total: CartOut['total'];
  } | null;
  latestOrder: {
    status: OrderOut['status'];
    items: readonly Pick<OrderOut['items'][number], 'name' | 'unit_price' | 'quantity' | 'line_total'>[];
    total: OrderOut['total'];
  } | null;
  etas: readonly number[]; // Minutes from tool results, cart, preview and latest order.
  userWords: readonly string[];
};

function words(text: string): string[] {
  return text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
}
function nameWords(text: string): string[] {
  return words(text).map(word => word.length > 3 && /[a-z]s$/.test(word) && !word.endsWith('ss') ? word.slice(0, -1) : word);
}
function normal(text: string): string { return ` ${nameWords(text).join(' ')} `; }

function containsName(full: string, short: string): boolean {
  const wanted = nameWords(short);
  let index = 0;
  for (const word of nameWords(full)) if (word === wanted[index]) index++;
  return index === wanted.length;
}

// Only names are used as an index. Descriptions and other catalogue fields never enter a prompt or log.
const catalogueNames = [...new Set([...dishData, ...restaurantData].map(({ name }) => normal(name)))]
  .sort((a, b) => b.length - a.length);
const copiedPhrases = new Set(Object.values(SKILLS).flatMap((text) => {
  const tokens = words(text.split(/\n(?:## Examples\b|User:)/u)[0]);
  return tokens.slice(0, -7).map((_, i) => tokens.slice(i, i + 8).join(' '));
}));

const numberPattern = String.raw`[+-]?\d(?:[\d,]*\d)?(?:\.\d+)?`;
const moneyUnit = String.raw`(?:₹|\bRs\.?|\bINR|(?:rupees|rupaye|rupaya|rupay|rs)\b|\/-)`;
const timeUnit = String.raw`min(?:ute)?s?\b`;
const rangeSeparator = String.raw`\s*(?:[-–—]|\bto\b)\s*`;
const rangeValue = `(?:${moneyUnit}\\s*)?(${numberPattern})\\s*(?:${moneyUnit}|${timeUnit})?`;
const rangePattern = new RegExp(
  `(?<![\\p{L}\\p{N}.,+-])${rangeValue}(?:${rangeSeparator}${rangeValue})+`, 'giu',
);
const rangeValues = new RegExp(`${rangeValue}(?:${rangeSeparator}|$)`, 'giu');

function rangeAmounts(text: string, unit: string): number[] {
  return [...text.matchAll(rangePattern)].filter((match) => new RegExp(unit, 'i').test(match[0]))
    .flatMap((match) => [...match[0].trim().matchAll(rangeValues)].map((value) => amount(value[1])));
}

function prices(text: string): number[] {
  text = text.normalize('NFKC');
  const single = [...text.matchAll(/(?:₹|\bRs\.?|\bINR)\s*([+-]?\d(?:[\d,]*\d)?(?:\.\d+)?)|(?<![\d.,+-])([+-]?\d(?:[\d,]*\d)?(?:\.\d+)?)\s*(?:(?:rupees|rupaye|rupaya|rupay|rs)\b|\/-)/gi)]
    .map((match) => amount(match[1] ?? match[2]));
  return [...single, ...rangeAmounts(text, moneyUnit)];
}

function wholeNumbers(text: string): number[] {
  return [...text.normalize('NFKC').matchAll(new RegExp(`(?<![\\p{L}\\p{N}.,+-])(${numberPattern})(?![\\p{L}\\p{N}.])`, 'gu'))]
    .map((match) => amount(match[1])).filter(Number.isFinite);
}

function amount(text: string): number {
  const valid = /^(?:\d+|\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d{2})*,\d{3})$/.test(text);
  return valid ? Number(text.replaceAll(',', '')) : NaN;
}

function deliveryTimes(text: string): number[] {
  text = text.normalize('NFKC');
  const single = [...text.matchAll(/(?<![\d.,+-])([+-]?\d(?:[\d,]*\d)?(?:\.\d+)?)\s*min(?:ute)?s?\b/gi)]
    .map((match) => amount(match[1]));
  return [...single, ...rangeAmounts(text, timeUnit)];
}

function mentionsLimit(text: string): boolean {
  return /\b(?:under|below|within|up\s+to|budget|limit|max(?:imum)?|andar|tak|se\s+kam|over|above)\b/i.test(text);
}

function cancelledClaim(text: string): boolean {
  return [...text.matchAll(/\bcancel(?:led|ed|\s+kar\s+diya|\s+ho\s+gaya)\b/gi)].some((match) =>
    !/\b(?:not|never|isn't|wasn't|hasn't|haven't)(?:\s+been)?\s*$/i.test(text.slice(0, match.index)),
  );
}

function placedClaim(text: string): boolean {
  return /\b(?:order\s+(?:(?:has|been|is|was|now|successfully|already)\s+)*(?:placed|confirmed|booked)|placed\s+(?:(?:your|the|an)\s+)?order|order\s+(?:kar\s+diya|ho\s+gaya))\b/i.test(text)
    || /ऑर्डर\s+(?:हो\s+गया|कर\s+दिया|कन्फर्म)/u.test(text);
}

function placeAction(text: string): boolean {
  // A restaurant name can contain "Place" without proposing an order.
  return /\b(?:order\s+place|place\s+(?:(?:your|the|an|another|this|my)\s+)?(?:order|it)|place\s+(?:karein|karen|karun|karna|karo))\b/i.test(text);
}

const unavailableAfterName = [
  /^(?:(?:is|are) (?:not (?:available|sold|served)|unavailable)|(?:isn t|aren t) (?:available|sold|served))(?:\s|$)/u,
  /^(?:(?:abhi )?(?:available nahi|nahi (?:milta|milti|milte|hai|hain))|(?:milta|milti|milte) nahi)(?:\s|$)/u,
  /^(?:(?:अभी )?(?:उपलब्ध नहीं|नहीं (?:मिलता|मिलती|मिलते|है|हैं))|(?:मिलता|मिलती|मिलते) नहीं)(?:\s|$)/u,
];
function unavailableRequest(sentence: string, name: string, userWords: string[]): boolean {
  const diet = /\b(?:pure veg|non veg|nonveg|veg|vegetarian|vegan|jain|eggetarian)\b|शाकाहारी|वेज|जैन/gu;
  const base = name.replace(diet, ' ').replace(/\s+/g, ' ').trim();
  if (!base || !userWords.some(text => containsName(text.replace(diet, ' '), base))) return false;
  const text = normal(sentence);
  for (let index = text.indexOf(name); index >= 0; index = text.indexOf(name, index + 1)) {
    const after = text.slice(index + name.length).trimStart();
    if (unavailableAfterName.some(pattern => pattern.test(after))) return true;
    const before = text.slice(0, index).trimEnd().replace(diet, ' ').trimEnd();
    if (/(?:^|\s)no$/u.test(before) && /^(?:(?:is|are) )?(?:available|sold|served)(?:\s|$)/u.test(after)) return true;
  }
  return false;
}

export function checkSentence(sentence: string, facts: KnownFacts): { ok: true } | { ok: false; reason: string } {
  sentence = sentence.normalize('NFKC');
  if (/\b[DR]\d+\b|`|<\||<\/?tool_call\b|\{[^{}]*["'“‘][^"'”’]+["'”’]\s*:|\b(?:const|let|var)\s+\w+\s*=|\bfunction\s*\w*\s*\(|=>|\b[a-z][a-z\d]*_[a-z\d_]+\b/iu.test(sentence)) {
    return { ok: false, reason: 'Internal tool syntax.' };
  }
  const tokens = words(sentence);
  if (tokens.some((_, i) => copiedPhrases.has(tokens.slice(i, i + 8).join(' ')))) {
    return { ok: false, reason: 'Text copied from a skill.' };
  }
  if (!facts.latestOrder && placedClaim(sentence)) return { ok: false, reason: 'No order exists.' };
  if (placeAction(sentence) || (!facts.latestOrder && /\bplaced\b/i.test(sentence))) {
    return { ok: false, reason: 'Ask for confirmation without place wording.' };
  }
  if (facts.latestOrder?.status !== 'CANCELLED' && cancelledClaim(sentence)) {
    return { ok: false, reason: 'No cancelled order exists.' };
  }

  const knownPrices = new Set<number>();
  const limit = mentionsLimit(sentence);
  if (limit) facts.userWords.flatMap(wholeNumbers).forEach((price) => knownPrices.add(price));
  const unitPrices = [...facts.dishes.map(({ price }) => price),
    ...(facts.cart?.items.map(({ dish }) => dish.price) ?? []),
    ...(facts.latestOrder?.items.map(({ unit_price }) => unit_price) ?? []),
  ];
  for (const price of unitPrices) for (let quantity = 1; quantity <= 20; quantity++) knownPrices.add(price * quantity);
  if (facts.cart) {
    knownPrices.add(facts.cart.total);
    facts.cart.items.forEach(({ line_total }) => knownPrices.add(line_total));
  }
  if (facts.latestOrder) {
    knownPrices.add(facts.latestOrder.total);
    facts.latestOrder.items.forEach(({ line_total }) => knownPrices.add(line_total));
  }
  if (prices(sentence).some((price) => !Number.isFinite(price) || !knownPrices.has(price))) {
    return { ok: false, reason: 'Unknown price.' };
  }
  const knownEtas = new Set(facts.etas);
  if (limit) facts.userWords.flatMap(wholeNumbers).forEach((eta) => knownEtas.add(eta));
  if (deliveryTimes(sentence).some((eta) => !Number.isFinite(eta) || !knownEtas.has(eta))) {
    return { ok: false, reason: 'Unknown delivery time.' };
  }

  const knownNames = [
    ...facts.dishes, ...facts.restaurants, ...(facts.cart?.items.map(({ dish }) => dish) ?? []),
    ...(facts.cart?.restaurant ? [facts.cart.restaurant] : []), ...(facts.latestOrder?.items ?? []),
  ].map(({ name }) => normal(name));
  const userWords = facts.userWords.map(normal);
  let remaining = normal(sentence);
  for (const name of catalogueNames) {
    if (!remaining.includes(name)) continue;
    if (!knownNames.some((full) => containsName(full, name)) && !userWords.some((text) => text.includes(name)) && !unavailableRequest(sentence, name, userWords)) {
      return { ok: false, reason: 'Unknown dish or restaurant.' };
    }
    // Prefer the longest match: a known full dish name may contain a shorter catalogue name.
    remaining = remaining.replaceAll(name, ' ');
  }
  return { ok: true };
}
