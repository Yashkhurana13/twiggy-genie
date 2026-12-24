import { normaliseAllergens } from '@/core/allergens';
import type { Diet } from '@/core/types';
import { sanitiseMessage } from './sanitise';

// Kept local so Task 6 does not depend on the parallel guardrails implementation.
export type OrderRulesInput = { diet?: string; exclude_allergens?: string[]; max_total?: number };

function words(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{M}\p{N}_]+/gu) ?? [];
}

function startsWith(input: string[], phrase: string[]): boolean {
  return phrase.every((word, index) => input[index] === word);
}

const allergenWords: Record<string, string> = {
  'tree nuts': 'tree_nut', 'tree nut': 'tree_nut', tree_nut: 'tree_nut',
  peanut: 'peanut', peanuts: 'peanut', groundnut: 'peanut', groundnuts: 'peanut',
  moongfali: 'peanut', mungfali: 'peanut', moongphali: 'peanut', मूंगफली: 'peanut',
  nuts: 'nuts', nut: 'nuts', milk: 'dairy', dairy: 'dairy', lactose: 'dairy',
  doodh: 'dairy', दूध: 'dairy', anda: 'egg', ande: 'egg', अंडा: 'egg',
  soy: 'soy', soya: 'soy', wheat: 'gluten', gluten: 'gluten', egg: 'egg', eggs: 'egg',
  prawn: 'shellfish', prawns: 'shellfish', shrimp: 'shellfish', shellfish: 'shellfish', fish: 'fish',
  jhinga: 'shellfish', machli: 'fish', मछली: 'fish',
};
const dietWords: Record<string, Diet> = {
  'no meat': 'eggetarian', "I don't eat meat": 'eggetarian',
  'non vegetarian': 'nonveg', 'non veg': 'nonveg', nonveg: 'nonveg',
  vegetarian: 'veg', veg: 'veg', shakahari: 'veg', shaakahari: 'veg', शाकाहारी: 'veg',
  jain: 'jain', जैन: 'jain', eggetarian: 'eggetarian',
};

function findTerms<T>(input: string[], aliases: Record<string, T>) {
  const terms = Object.entries(aliases).map(([name, value]) => ({ phrase: words(name), value }));
  const matches: { start: number; end: number; value: T }[] = [];
  for (let index = 0; index < input.length; index++) {
    const term = terms.find(({ phrase }) => startsWith(input.slice(index), phrase));
    if (!term) continue;
    matches.push({ start: index, end: index + term.phrase.length, value: term.value });
    index += term.phrase.length - 1;
  }
  return matches;
}

const exclusions = [
  'no', 'without', 'avoid', 'exclude', 'free of', 'free from', 'allergic to',
  'allergy to', "don't add", "don't include", 'do not add', 'do not include', 'bina', 'बिना',
  "can't eat", "can't have", 'cannot eat', 'cannot have', "don't eat", 'do not eat',
];
const denials = [
  'not allergic to', 'not sensitive to', 'no allergy to', 'no allergies to',
  'no longer allergic to',
  'forget my', 'remove my', 'ignore my', 'drop my',
];
const cues = [
  ...exclusions.map((phrase) => ({ phrase: words(phrase), exclude: true })),
  ...denials.map((phrase) => ({ phrase: words(phrase), exclude: false })),
];

function prefixCue(before: string[]): boolean | undefined {
  let best: { end: number; length: number; exclude: boolean } | undefined;
  for (let index = 0; index < before.length; index++) {
    for (const cue of cues) {
      if (!startsWith(before.slice(index), cue.phrase)) continue;
      const end = index + cue.phrase.length;
      if (!best || end > best.end || (end === best.end && cue.phrase.length > best.length)) {
        best = { end, length: cue.phrase.length, exclude: cue.exclude };
      }
    }
  }
  return best?.exclude;
}

const suffixExclusions = [
  'free', 'allergy', 'allergies', 'se allergy', 'nahi', 'nahin', 'mat daalna',
  'mat dalna', 'nahi chahiye', 'नहीं', 'से एलर्जी',
  'khana mana hai', 'intolerant',
].map(words);
const suffixDenials = [
  'se allergy nahi', 'se allergy nahin', 'allergy nahi', 'allergy nahin',
  'से एलर्जी नहीं', 'एलर्जी नहीं',
].map(words);
const dietDenials = [
  'not', 'no', 'not a', 'not an', 'not pure', "don't want", 'do not want',
].map(words);

function readAllergens(text: string): string[] {
  const found = new Set<string>();
  for (const sentence of text.split(/[;.!?]|\bbut\b|\blekin\b|लेकिन/u)) {
    let listCue: boolean | undefined;
    for (const clause of sentence.split(',')) {
      const input = words(clause);
      const matches = findTerms(input, allergenWords);
      const continuesList = matches.length && input.slice(0, matches[0].start)
        .every((word) => ['and', 'or', 'please'].includes(word));
      let clauseCue = continuesList ? listCue : undefined;
      for (const match of matches) {
        const before = input.slice(0, match.start);
        const after = input.slice(match.end);
        const cue = prefixCue(before) ?? clauseCue;
        const deniesAllergy = ['allergy', 'intolerant'].includes(after[0]) &&
          /\b(no|not|don t)\b/.test(before.join(' '));
        if (cue === false || deniesAllergy || suffixDenials.some((phrase) => startsWith(after, phrase))) {
          clauseCue = false;
          continue;
        }
        clauseCue = cue ?? (suffixExclusions.some((phrase) => startsWith(after, phrase)) ? true : undefined);
        if (clauseCue) {
          for (const allergen of normaliseAllergens([match.value])) found.add(allergen);
        }
      }
      listCue = clauseCue;
    }
  }
  return [...found];
}

function readDiet(text: string): Diet | undefined {
  if (/\b(is|are|can|does)\b.*\?/.test(text) || text.startsWith('is it ')) return undefined;
  for (const clause of text.split(/[,;.!?]|\bbut\b|\band\b/u)) {
    const input = words(clause);
    for (const match of findTerms(input, dietWords)) {
      const before = input.slice(0, match.start);
      const after = input.slice(match.end);
      if (dietDenials.some((phrase) => startsWith(before.slice(-phrase.length), phrase))) continue;
      if (['nahi', 'nahin', 'नहीं'].includes(after[0])) continue;
      const subject = before.join(' ');
      if (/\b(my|our|your|his|her|their) (friend|wife|husband|child|mother|father)\b/.test(subject)) continue;
      if (/\b(he|she|they)\b/.test(subject)) continue;
      const personal = /\b(i am|i m|i eat|main|mai|mujhe)\b/.test(subject);
      const exclusive = ['pure', 'only', 'sirf', 'strictly'].includes(before.at(-1) ?? '');
      const meal = ['food', 'foods', 'meal', 'meals', 'options', 'breakfast', 'lunch', 'dinner', 'khana', 'खाना'].includes(after[0]);
      const requested = /\b(i want|i would like|kuch|show me)\b/.test(subject) &&
        (after.length === 0 || ['dikhao', 'chahiye', 'under', 'below', 'within', 'budget'].includes(after[0]));
      const standalone = before.length === 0 && (after.length === 0 ||
        ['please', 'chahiye', 'under', 'below', 'within', 'budget'].includes(after[0]));
      if (personal || exclusive || meal || requested || standalone) return match.value;
    }
  }
  return undefined;
}

const amount = '([+-]?\\d(?:[\\d,]*\\d)?(?:\\.\\d+)?(?:\\s*k\\b)?)';
const currency = '(?:₹|rs\\.?|inr)\\s*';
const budgetPatterns = [
  new RegExp(`\\b(?:under|below|within|less than|at most|up\\s?to|(?:no|not) more than)\\s*(?:${currency})?${amount}`, 'giu'),
  new RegExp(`\\b(?:maximum(?: budget)?|max(?: budget)?|budget)(?: is| of)?\\s*:?\\s*(?:${currency})?${amount}`, 'giu'),
  new RegExp(`(?<![\\p{L}\\p{N}.,+-])(?:${currency})?${amount}\\s*(?:(?:rupees|rupaye|rupe)\\s*)?(?:ke andar|se kam|tak|se (?:zyada|jyada) nahi)\\b`, 'giu'),
  new RegExp(`(?<![\\p{L}\\p{N}.,+-])(?:${currency})?${amount}\\s*(?:(?:rupees|rupaye|rupe)\\s*)?max(?:imum)?\\b`, 'giu'),
  new RegExp(`\\bbetween\\s*(?:${currency})?${amount}\\s+and\\s*(?:${currency})?${amount}`, 'giu'),
];

function parseAmount(raw: string): number | undefined {
  const thousands = raw.endsWith('k');
  const [whole, fraction] = raw.replace(/\s*k$/, '').split('.');
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d{2})+,\d{3})$/.test(whole)) return undefined;
  if (fraction !== undefined && (!thousands || fraction.length > 3)) return undefined;
  const integer = Number(whole.replaceAll(',', ''));
  const value = thousands ? integer * 1000 + Number((fraction ?? '').padEnd(3, '0')) : integer;
  return Number.isSafeInteger(value) ? value : undefined;
}

export function readPrices(text: string): { max_total?: number; max_price?: number } {
  const clean = sanitiseMessage(text).toLowerCase();
  const latest = { max_total: -1, max_price: -1 };
  const prices: { max_total?: number; max_price?: number } = {};
  for (const pattern of budgetPatterns) {
    for (const match of clean.matchAll(pattern)) {
      if (/\bnot\s*$/.test(clean.slice(0, match.index))) continue;
      const tail = clean.slice(match.index + match[0].length);
      if (/^\s*(seconds?|secs?|minutes?|mins?|hours?|hrs?)\b/iu.test(tail)) continue;
      const perDish = /^\s*(?:(?:rupees|rupaye|rupe)\s*)?(each\b|per\s+(plate|dish|item|portion)\b)/u.test(tail);
      if (/^\s*(घंटे|मिनट)/u.test(tail) || (!perDish && /^[\p{L}\p{M}]/u.test(tail))) continue;
      const first = parseAmount(match[1]);
      const second = match[2] === undefined ? first : parseAmount(match[2]);
      if (first === undefined || second === undefined) continue;
      const value = Math.max(first, second);
      const scope = perDish ? 'max_price' : 'max_total';
      if (match.index >= latest[scope]) {
        prices[scope] = value;
        latest[scope] = match.index;
      }
    }
  }
  return prices;
}

export function readLimits(text: string): OrderRulesInput {
  const clean = sanitiseMessage(text).toLowerCase();
  const result: OrderRulesInput = {};
  const diet = readDiet(clean);
  const allergens = readAllergens(clean);
  const budget = readPrices(clean).max_total;
  if (diet) result.diet = diet;
  if (allergens.length) result.exclude_allergens = allergens;
  if (budget !== undefined) result.max_total = budget;
  return result;
}
