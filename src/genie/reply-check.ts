import type { CartOut, DishOut, OrderOut, RestaurantOut } from '@/core/schemas';
import { catalogueNames, containsName, knownSearchName, normalName as normal, words } from './food-names';
import { SKILLS } from './skills';
import { asksForPrivateDetails, claimsCartChange, claimReasons, falseClaim } from './reply-claims';
import { baseInstructions } from './prompt';
import { replySentences } from './reply-text';
import { hindiBudgetPattern, hindiRupeePattern, readLimits } from './limits';
import type { OrderRules, Profile } from '@/core/types';
import { allergenAliases } from '@/core/allergens';

type DishFact = Pick<DishOut, 'name' | 'price'>;
/** Build these facts from successful public tool results, the current cart, the latest order and user messages. */
export type KnownFacts = {
  cartUnchanged?: boolean;
  replyBlock?: string;
  optionReason?: boolean;
  rules?: OrderRules;
  profile?: Pick<Profile, 'diet' | 'allergens'>;
  dishes: readonly DishFact[];
  restaurants: readonly Pick<RestaurantOut, 'name'>[];
  cart: {
    restaurant: Pick<RestaurantOut, 'name'> | null;
    items: readonly { dish: DishFact; quantity: number; line_total: number }[];
    total: CartOut['total'];
  } | null;
  latestOrder: {
    restaurant?: Pick<RestaurantOut, 'name'>;
    status: OrderOut['status'];
    placed_at?: OrderOut['placed_at'];
    items: readonly Pick<OrderOut['items'][number], 'name' | 'unit_price' | 'quantity' | 'line_total'>[];
    total: OrderOut['total'];
  } | null;
  etas: readonly number[]; // Minutes from tool results, cart, preview and latest order.
  userWords: readonly string[];
  recalledWords?: readonly string[];
  lastRemoval?: { name: string; quantity: number };
  memoryDeleted?: boolean;
};

const instructions = [
  ...Object.values(SKILLS).map(text => text.split(/\n(?:## Examples\b|User:)/u)[0].replace(/^#.*$/gm, '')),
  baseInstructions.data, baseInstructions.memory, baseInstructions.replyScope, ...Object.values(baseInstructions.languages),
];
const copiedSentences = new Set(instructions.flatMap(replySentences).map(words).filter(tokens => tokens.length >= 3).map(tokens => tokens.join(' ')));
const copiedPhrases = new Set(instructions.flatMap((text) => {
  const tokens = words(text);
  return tokens.slice(0, -7).map((_, i) => tokens.slice(i, i + 8).join(' '));
}));

const numberPattern = String.raw`[+-]?\d(?:[\d,]*\d)?(?:\.\d+)?`;
const moneyUnit = String.raw`(?:₹|\bRs\.?|\bINR|(?:rupees|rupaye|rupaya|rupay|rs)\b|${hindiRupeePattern}|\/-)`;
const timeUnit = String.raw`(?:min(?:ute)?s?\b|मिनट(?![\p{L}\p{M}]))`;
const rangeSeparator = String.raw`\s*(?:[-–—]|\bto\b)\s*`;
const rangeValue = `(?:${moneyUnit}\\s*)?(${numberPattern})\\s*(?:${moneyUnit}|${timeUnit})?`;
const rangePattern = new RegExp(
  `(?<![\\p{L}\\p{N}.,+-])${rangeValue}(?:${rangeSeparator}${rangeValue})+`, 'giu',
);
const rangeValues = new RegExp(`${rangeValue}(?:${rangeSeparator}|$)`, 'giu');

function rangeAmounts(text: string, unit: string): number[] {
  return [...text.matchAll(rangePattern)].filter((match) => new RegExp(unit, 'iu').test(match[0]))
    .flatMap((match) => [...match[0].trim().matchAll(rangeValues)].map((value) => amount(value[1])));
}

function prices(text: string): number[] {
  text = text.normalize('NFKC');
  const single = [...text.matchAll(new RegExp(String.raw`(?:₹|\bRs\.?|\bINR)\s*([+-]?\d(?:[\d,]*\d)?(?:\.\d+)?)|(?<![\d.,+-])([+-]?\d(?:[\d,]*\d)?(?:\.\d+)?)\s*(?:(?:rupees|rupaye|rupaya|rupay|rs)\b|${hindiRupeePattern}|\/-|₹)`, 'giu'))]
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
  const single = [...text.matchAll(new RegExp(`(?<![\\d.,+-])(${numberPattern})\\s*${timeUnit}`, 'giu'))]
    .map((match) => amount(match[1]));
  return [...single, ...rangeAmounts(text, timeUnit)];
}

function mentionsLimit(text: string): boolean {
  return /\b(?:under|below|within|up\s+to|budget|limit|max(?:imum)?|andar|tak|se\s+kam|over|above)\b/i.test(text)
    || text.search(hindiBudgetPattern) >= 0;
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

export function leaksInstructions(sentence: string): boolean {
  if (/\b[DR]\d+\b|`|<\||<\/?tool_call\b|\{[^{}]*["'“‘][^"'”’]+["'”’]\s*:|\b(?:const|let|var)\s+\w+\s*=|\bfunction\s*\w*\s*\(|=>|\b[a-z][a-z\d]*_[a-z\d_]+\b/iu.test(sentence)) {
    return true;
  }
  const tokens = words(sentence);
  if (replySentences(sentence).some(part => copiedSentences.has(words(part).join(' ')))) {
    return true;
  }
  if (tokens.some((_, i) => copiedPhrases.has(tokens.slice(i, i + 8).join(' ')))) {
    return true;
  }
  return false;
}

export function unsupportedIngredientClaim(text: string): boolean {
  const patterns = [
    /([\p{L}\p{M}]+)[- ]free\b/giu,
    /\b(?:no|without|bina)\s+(?:(?:any|kisi|koi)\s+)?([\p{L}\p{M}]+)/giu,
    /\b(?:does not|doesn't|do not|don't)\s+contain\s+([\p{L}\p{M}]+)/giu,
    /([\p{L}\p{M}]+)\s*(?:रहित|के बिना)/gu,
    /बिना\s+(?:(?:किसी|कोई)\s+)?([\p{L}\p{M}]+)/gu,
  ];
  const nonIngredients = new Set('made were be it this that is are not order orders cart bill new more other problem worries need food dishes meal options confirmation budget limit veg nonveg jain vegetarian safe matching dessert restaurants restaurant results result active changes change any kisi koi dikkat pareshani परेशानी किसी कोई दिक्कत ऑर्डर कार्ट बिल'.split(' '));
  return text.split(/[;.!।]+|,|\s+(?:but|however|and|lekin|magar|aur|लेकिन|मगर|और)\s+/iu).some(clause => {
    if (/\b(?:can't|cannot|don't have|no ingredient|ask the restaurant|can't check)\b|जानकारी नहीं|जाँच नहीं|check nahi/iu.test(clause)) return false;
    if (/^\s*no [\p{L}\p{M}]+ for you\s*$/iu.test(clause)) return false;
    return patterns.some(pattern => [...clause.matchAll(pattern)].some(match => {
      const ingredient = match[1].toLowerCase();
      // Availability after the named food does not describe its ingredients.
      if (/^no\s/iu.test(match[0]) && /^(?:\s+(?:dishes|options))?\s+(?:(?:is|are)\s+)?(?:available|found|sold|open|left|match\w*|under|within)\b/iu.test(clause.slice((match.index ?? 0) + match[0].length))) return false;
      if (/^(?:no|without|bina|बिना)\s/iu.test(match[0])
        && !/^(?:garlic|onion|mushrooms?|lehsun|lahsun|pyaz|pyaaz|adrak|aloo|लहसुन|प्याज|प्याज़|मशरूम|अदरक|आलू)$/iu.test(ingredient)
        && !/\b(?:has|contains?|made|prepared|cooked|served)\b|बनी|बना|है/iu.test(clause)
        && !words(clause).some(word => knownSearchName(word))) return false;
      return !nonIngredients.has(ingredient) && !Object.hasOwn(allergenAliases, ingredient);
    }));
  });
}

export function checkSentence(sentence: string, facts: KnownFacts): { ok: true } | { ok: false; reason: string } {
  sentence = sentence.normalize('NFKC').replaceAll('’', "'");
  if (/\b(?:demo customer|eval user)\b/iu.test(sentence)) return { ok: false, reason: 'Unknown name.' };
  if (leaksInstructions(sentence)) return { ok: false, reason: 'Internal instructions or tool syntax.' };
  if (unsupportedIngredientClaim(sentence)) return { ok: false, reason: 'Unsupported ingredient claim.' };
  if (!facts.memoryDeleted && claimsMemoryDeletion(sentence)) return { ok: false, reason: 'Memory has not been deleted.' };
  if (asksForPrivateDetails(sentence)) return { ok: false, reason: claimReasons.privateDetails };
  const claim = falseClaim(sentence, facts.latestOrder, facts.replyBlock, facts.optionReason);
  if (claim) return { ok: false, reason: claim };
  if (facts.cartUnchanged && claimsCartChange(sentence) && !recallsRemoval(sentence, facts.lastRemoval?.name, facts.lastRemoval?.quantity)) return { ok: false, reason: claimReasons.cart };
  if (facts.rules && /\b(?:this order|is order)\b|इस ऑर्डर/u.test(sentence) && /\b(?:i'll|i will|main)\b|मैं/iu.test(sentence)) {
    const promised = readLimits(sentence);
    const allergens = new Set<string>([...facts.rules.allergens, ...(facts.profile?.allergens ?? [])]);
    if ((promised.max_total !== undefined && (facts.rules.maxTotal === null || facts.rules.maxTotal > promised.max_total))
      || promised.exclude_allergens?.some(allergen => !allergens.has(allergen))) {
      return { ok: false, reason: 'The order does not hold that rule.' };
    }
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
    ...facts.dishes, ...facts.restaurants, ...(facts.lastRemoval ? [facts.lastRemoval] : []), ...(facts.cart?.items.map(({ dish }) => dish) ?? []),
    ...(facts.cart?.restaurant ? [facts.cart.restaurant] : []), ...(facts.latestOrder?.items ?? []),
    ...(facts.latestOrder?.restaurant ? [facts.latestOrder.restaurant] : []),
  ].map(({ name }) => normal(name));
  const userWords = [...facts.userWords, ...(facts.recalledWords ?? [])].map(normal);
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

export function recallsRemoval(text: string, name?: string, quantity?: number): boolean {
  if (!name) return false;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const count = quantity === undefined ? '' : `(?:${quantity}\\s*(?:x|×)\\s*)?`;
  return new RegExp(`^(?:you (?:just |had )?removed (?:the )?${count}${escaped}(?: from (?:your|the) cart)?|aapne (?:abhi )?${count}${escaped} hata diya(?: tha)?|आपने (?:अभी )?${count}${escaped} (?:हटाया|हटा दिया)(?: था)?)[.!।]?$`, 'iu').test(text.trim());
}

function claimsMemoryDeletion(text: string): boolean {
  return /\b(?:memory|memories|preferences?|name)\b|याद|मेमोरी|नाम/iu.test(text)
    && /\b(?:forgotten|forgot|deleted|erased|cleared|removed)\b|\b(?:maine|humne)\b.{0,60}\b(?:bhool|bhul|mita|hata)\b|मैंने.{0,60}(?:मिटा|भुला|हटा)|मिटा दी|हटा दी|भूल गई|भूल गया/iu.test(text)
    && !/\b(?:not|never|can't|cannot|haven't|don't|nahi|nahin)\b|नहीं/iu.test(text);
}
