import { allergenAliases } from '@/core/allergens';
import type { Diet } from '@/core/types';
import { sanitiseMessage } from './sanitise';

// Kept local so Task 6 does not depend on the parallel guardrails implementation.
// `diet` keeps single-diet callers compatible; `diets` carries an intersection.
export type OrderRulesInput = { diet?: string; diets?: Diet[]; exclude_allergens?: string[]; max_total?: number };

function words(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{M}\p{N}_]+/gu) ?? [];
}

function startsWith(input: string[], phrase: string[]): boolean {
  return phrase.every((word, index) => input[index] === word);
}

const dietWords: Record<string, Diet> = {
  'no meat': 'eggetarian', "I don't eat meat": 'eggetarian',
  'non vegetarian': 'nonveg', 'non veg': 'nonveg', nonveg: 'nonveg',
  vegetarian: 'veg', veg: 'veg', shakahari: 'veg', shaakahari: 'veg', शाकाहारी: 'veg',
  jain: 'jain', जैन: 'jain', eggetarian: 'eggetarian',
};

function findTerms<T>(input: string[], aliases: Record<string, T>) {
  const terms = Object.entries(aliases).map(([name, value]) => ({ phrase: words(name), value }))
    .sort((a, b) => b.phrase.length - a.phrase.length);
  const matches: { start: number; end: number; value: T }[] = [];
  for (let index = 0; index < input.length; index++) {
    const term = terms.find(({ phrase }) => startsWith(input.slice(index), phrase));
    if (!term) continue;
    matches.push({ start: index, end: index + term.phrase.length, value: term.value });
    index += term.phrase.length - 1;
  }
  return matches;
}

const determiner = '(?:any|the|my|a|an|extra|some|all)';
const determiners = `(?:\\s+${determiner})*`;
const negativeAuxiliary = '(?:don t|dont|do not|can t|cant|cannot|can not|won t|wont|never)';
const negativeTarget = new RegExp(`(?:^|\\s)(?:no|not|without|avoid|skip|exclude|remove|hold|leave out|minus|never|bina|बिना)${determiners}$`, 'u');
// The verb is an arbitrary word. Only the function words between its object
// and the allergen are constrained, so "no spicy" cannot target later butter.
const negativeCommand = new RegExp(`(?:^|\\s)${negativeAuxiliary}\\s+[\\p{L}\\p{M}]+(?:\\s+(?:${determiner}|it|with|me|us|to|for|please))*$`, 'u');
const allergyPredicate = new RegExp(`(?:^|\\s)(?:allergic|allergy|allergies|intolerant|sensitive|react)\\s+to${determiners}$`, 'u');
const allergyLabel = new RegExp(`(?:^|\\s)(?:allergic|allergy|allergies|allergens)\\s*:${determiners}$`, 'u');
const deniedPredicate = /(?:^|\s)(?:not|no(?: longer)?|don t|dont|do not|cannot|can not|can t|cant|wont|won t)$/u;
const freeOf = new RegExp(`(?:^|\\s)free\\s+(?:of|from)${determiners}$`, 'u');

function prefixCue(before: string[]): boolean | undefined {
  const text = before.join(' ');
  const predicate = text.match(allergyPredicate) ?? text.match(allergyLabel);
  if (predicate) {
    return !deniedPredicate.test(text.slice(0, predicate.index).trim());
  }
  if (negativeTarget.test(text) || negativeCommand.test(text) || freeOf.test(text)) return true;
  return undefined;
}

const negations = new Set(['mat', 'nahi', 'nahin', 'na', 'मत', 'नहीं', 'नहि', 'ना']);
const wrappers = new Set(['wali', 'wala', 'wale', 'cheez', 'cheezein', 'khana', 'वाली', 'वाला', 'वाले', 'चीज', 'चीज़', 'चीजें', 'खाना']);
const harmNouns = new Set(['allergy', 'allergies', 'dikkat', 'problem', 'takleef', 'pareshani', 'reaction', 'bimar', 'एलर्जी', 'दिक्कत', 'समस्या', 'प्रॉब्लम', 'तकलीफ', 'तकलीफ़', 'परेशानी', 'प्रतिक्रिया', 'रिएक्शन', 'बीमार']);
const harmPredicates = new Set(['suit', 'hazam', 'hazm', 'हजम', 'हज़म', 'सूट']);

function suffixCue(after: string[]): { exclude: boolean; denied: boolean } {
  let index = 0;
  while (wrappers.has(after[index])) index++;
  const tail = after.slice(index);
  const harmIndex = ['se', 'ki', 'से', 'की'].includes(tail[0]) ? 1 : 0;
  const harm = harmIndex === 1 ? harmNouns.has(tail[1]) : ['allergy', 'allergies', 'intolerant'].includes(tail[0]);
  if (harm) {
    // Negation attached to the harm noun denies it. A later command such as
    // "allergy hai mat bhejna" still excludes the food, regardless of its verb.
    const denied = ['nahi', 'nahin', 'na', 'नहीं', 'नहि', 'ना', 'not'].includes(tail[harmIndex + 1]);
    return { exclude: !denied, denied };
  }
  if (harmPredicates.has(tail[0])) tail.shift();
  // "nahi to ..." offers another dish; it is not a food prohibition.
  const choice = tail.some((word, position) => negations.has(word) && ['to', 'toh', 'तो'].includes(tail[position + 1]));
  const negative = !choice && negations.has(tail[0]);
  const englishHarm = /^(?:makes? me sick|gives? me hives|upsets? my stomach)(?: |$)/u.test(tail.join(' '));
  return { exclude: negative || tail[0] === 'free' || ['mana', 'मना'].includes(tail[0]) || englishHarm, denied: false };
}

const clauseJoiners = new Set([',', 'and', 'aur', 'और', 'or', 'ya', 'या', 'n', '&', '/', '+', 'plus']);
function clauseBefore(input: string[]): string[] {
  let start = input.length;
  while (start && !clauseJoiners.has(input[start - 1])) start--;
  return input.slice(start);
}
function clauseAfter(input: string[]): string[] {
  const next = input.findIndex(word => clauseJoiners.has(word));
  return next < 0 ? input : input.slice(0, next);
}

function listTail(input: string[]): boolean {
  return !input.length || clauseJoiners.has(input[0]) || suffixCue(input).exclude || suffixCue(input).denied ||
    ['please', 'pls', 'ke', 'के'].includes(input[0]);
}
const dietDenials = [
  'not', 'no', 'not a', 'not an', 'not pure', "don't want", 'do not want',
].map(words);

function readAllergens(text: string): string[] {
  const found = new Set<string>();
  for (const sentence of text.split(/[;.!?।]|\b(?:but|par|lekin|magar|however)\b|(?<![\p{L}\p{M}])(?:लेकिन|पर|मगर)(?![\p{L}\p{M}])/u)) {
    // Keep symbolic joiners: dropping '/' or ',' loses the boundary of a list.
    const input = sentence.replace(/\b(allergic|allergy|allergies|allergens)\s*[-–—]\s*/gu, '$1: ')
      .match(/[\p{L}\p{M}\p{N}_]+|[:,/&+]/gu) ?? [];
    const matches = findTerms(input, allergenAliases);
    let previousEnd = 0;
    let previousDenied = false;
    let previousExcluded = false;
    for (let index = 0; index < matches.length; index++) {
      const first = matches[index];
      const list = [first];
      while (index + 1 < matches.length) {
        const gap = input.slice(matches[index].end, matches[index + 1].start);
        if (!isListJoin(gap)) break;
        // A comma followed by "butter naan" is a new request. Bare allergen
        // items and a list's shared trailing cue still stay together.
        const nextTail = input.slice(matches[index + 1].end, matches[index + 2]?.start);
        if (gap.includes(',') && !listTail(nextTail)) break;
        list.push(matches[++index]);
      }
      const last = list.at(-1)!;
      // Cues cannot cross another allergen's predicate or a contrast boundary.
      const bridge = input.slice(previousEnd, first.start);
      const before = clauseBefore(bridge);
      const after = clauseAfter(input.slice(last.end, matches[index + 1]?.start));
      const cue = prefixCue(before);
      const deniesAllergy = ['allergy', 'allergies', 'intolerant'].includes(after[0]) &&
        /(?:^| )(?:no|not|don t have|dont have|do not have)(?: a| any)?$/.test(before.join(' '));
      const suffix = suffixCue(after);
      const suffixDenial = suffix.denied;
      const suffixExclusion = suffix.exclude;
      const retraction = /\b(?:forget|remove|ignore|drop) my\b/u.test(before.join(' ')) &&
        ['allergy', 'allergies', 'intolerant'].includes(after[0]);
      // Conflicting cues keep the exclusion; an unambiguous denial suppresses it.
      const denied = deniesAllergy || retraction || (suffixDenial && cue !== true) ||
        (cue === false && !suffixExclusion);
      const correctiveOnly = previousDenied && before.includes('only');
      // "peanut free and dairy" still shares the exclusion, but a new predicate
      // ("peanut allergy and I love dairy") ends it.
      const continuedExclusion: boolean = previousExcluded && !before.length &&
        suffixCue(clauseAfter(bridge)).exclude && listTail(after);
      const excluded: boolean = !denied && (cue === true || correctiveOnly || continuedExclusion || suffixExclusion);
      if (excluded) {
        for (const match of list) for (const allergen of match.value) found.add(allergen);
      }
      previousEnd = last.end;
      previousDenied = denied;
      previousExcluded = excluded;
    }
  }
  return [...found];
}

function isListJoin(input: string[]): boolean {
  return input.join(' ').replace(/as well as/gu, 'and').split(' ')
    .every(word => ['', 'and', 'aur', 'और', 'or', 'ya', 'या', 'n', ',', '&', '/', '+', 'plus', 'any', 'the', 'my', 'a', 'an', 'extra'].includes(word));
}

function readDiets(text: string): Diet[] {
  const found = new Set<Diet>();
  const person = /\b(my|our|your|his|her|their) (friend|wife|husband|child|mother|father)\b/gu;
  const recipients = new Set<string>();
  for (const match of text.matchAll(/\bfor ((?:my|our|your|his|her|their) (?:friend|wife|husband|child|mother|father)|her|him|them)\b/gu)) {
    if (['her', 'him', 'them'].includes(match[1])) {
      const antecedent = [...text.slice(0, match.index).matchAll(person)].at(-1)?.[0];
      if (antecedent) recipients.add(antecedent);
    } else recipients.add(match[1]);
  }
  let lastPerson: string | undefined;
  let otherPerson = false;
  for (const clause of text.split(/[,;.!?।&/+]|\b(?:but|and|aur|or|ya|plus|as well as)\b|(?<![\p{L}\p{M}])(?:और|या)(?![\p{L}\p{M}])/u)) {
    if (/^\s*(?:is|are|can|does)\b/u.test(clause)) { otherPerson = true; continue; }
    const input = words(clause);
    const subjectPerson = [...clause.matchAll(person)].at(-1)?.[0];
    if (subjectPerson) { lastPerson = subjectPerson; otherPerson = !recipients.has(subjectPerson); }
    else if (/\b(?:he|she|they)\b/u.test(clause)) otherPerson = !lastPerson || !recipients.has(lastPerson);
    else if (/\b(?:i am|i m|i eat|i follow|i want|i would like|main|mai|mujhe)\b/u.test(input.join(' ')) || input.includes('मैं')) otherPerson = false;
    for (const match of findTerms(input, dietWords)) {
      const before = input.slice(0, match.start);
      const after = input.slice(match.end);
      if (dietDenials.some((phrase) => startsWith(before.slice(-phrase.length), phrase))) continue;
      if (['nahi', 'nahin', 'नहीं'].includes(after[0])) continue;
      const subject = before.join(' ');
      if (otherPerson) continue;
      const personal = /\b(i am|i m|i eat|i follow|main|mai|mujhe)\b/.test(subject) || before.includes('मैं');
      const recipient = lastPerson !== undefined && recipients.has(lastPerson) && /\b(?:is|are|s)\b/u.test(subject);
      const exclusive = ['pure', 'only', 'sirf', 'strictly'].includes(before.at(-1) ?? '') ||
        after[0] === 'only' || startsWith(after, ['hi', 'chahiye']);
      const meal = ['diet', 'diets', 'food', 'foods', 'meal', 'meals', 'options', 'breakfast', 'lunch', 'dinner', 'khana', 'खाना'].includes(after[0]);
      const requested = /\b(i want|i would like|kuch|show me)\b/.test(subject) &&
        (after.length === 0 || ['dikhao', 'chahiye', 'under', 'below', 'within', 'budget'].includes(after[0]));
      const standalone = before.length === 0 && (after.length === 0 ||
        ['please', 'chahiye', 'hoon', 'hun', 'हूँ', 'under', 'below', 'within', 'budget'].includes(after[0]));
      if (personal || recipient || exclusive || meal || requested || standalone) found.add(match.value);
    }
  }
  return [...found];
}

const hundreds: Record<string, number> = { एक: 1, दो: 2, तीन: 3, चार: 4, पाँच: 5, पांच: 5, छह: 6, सात: 7, आठ: 8, नौ: 9 };
const amount = `([+-]?\\d(?:[\\d,]*\\d)?(?:\\.\\d+)?(?:\\s*k\\b)?|(?:${Object.keys(hundreds).join('|')})\\s+सौ)`;
const currency = '(?:₹|rs\\.?|inr)\\s*';
export const hindiRupeePattern = String.raw`(?:रुपये|रुपए|रूपये|रूपए|रुपया|रु\.?)(?![\p{L}\p{M}])`;
// Shared with food-query cleaning so budget words cannot become a dish name.
export const hindiBudgetPattern = new RegExp(`(?<![\\p{L}\\p{M}\\p{N}.,+-])(?:${currency})?${amount}\\s*(?:${hindiRupeePattern}\\s*)?(?:के\\s+(?:अंदर|अन्दर)|से\\s+कम|तक|से\\s+(?:ज\\u093c?|ज़)्यादा\\s+नहीं)(?![\\p{L}\\p{M}\\p{N}])`, 'giu');
const budgetPatterns = [
  hindiBudgetPattern,
  new RegExp(`\\b(?:under|below|within|less than|at most|up\\s?to|(?:no|not) more than)\\s*(?:${currency})?${amount}`, 'giu'),
  new RegExp(`\\b(?:maximum(?: budget)?|max(?: budget)?|budget|(?:i can )?spend)(?: is| of)?\\s*:?\\s*(?:${currency})?${amount}`, 'giu'),
  new RegExp(`(?<![\\p{L}\\p{N}.,+-])(?:${currency})?${amount}\\s*(?:(?:rupees|rupaye|rupe)\\s*)?(?:ke andar|se kam|tak|se (?:zyada|jyada) nahi)\\b`, 'giu'),
  new RegExp(`(?<![\\p{L}\\p{N}.,+-])(?:${currency})?${amount}\\s*(?:(?:rupees|rupaye|rupe)\\s*)?max(?:imum)?\\b`, 'giu'),
  new RegExp(`\\bbetween\\s*(?:${currency})?${amount}\\s+and\\s*(?:${currency})?${amount}`, 'giu'),
  new RegExp(`(?<![\\p{L}\\p{N}.,+-])(?:${currency})?${amount}\\s*(?:(?:rupees|rupaye|rupe)\\s*)?(?=each\\b|per\\s+(?:plate|dish|item|portion)\\b)`, 'giu'),
];

function parseAmount(raw: string): number | undefined {
  const hundred = /^(\S+)\s+सौ$/u.exec(raw);
  if (hundred) return hundreds[hundred[1]] * 100;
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
      if (/\b(?:ratings?|spice|stars?)(?:\s+(?:level|score|should|must|be|is|of))*\s*$/iu.test(clean.slice(0, match.index))) continue;
      const tail = clean.slice(match.index + match[0].length);
      if (/^\s*(seconds?|secs?|minutes?|mins?|hours?|hrs?|plates?|portions?|items?|dishes|people|persons?|guests?|stars?|ratings?|spice)\b/iu.test(tail)) continue;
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
  const diets = readDiets(clean);
  const allergens = readAllergens(clean);
  const budget = readPrices(clean).max_total;
  if (diets.length) result.diet = diets[0];
  if (diets.length > 1) result.diets = diets;
  if (allergens.length) result.exclude_allergens = allergens;
  if (budget !== undefined) result.max_total = budget;
  return result;
}
