import dishData from '../../data/dishes.json';
import restaurantData from '../../data/restaurants.json';

export function words(text: string): string[] {
  return text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
}
function nameWords(text: string): string[] {
  return words(text).map(word => word.length > 3 && /[a-z]s$/.test(word) && !word.endsWith('ss') ? word.slice(0, -1) : word);
}
export function normalName(text: string): string { return ` ${nameWords(text).join(' ')} `; }
export function containsName(full: string, short: string): boolean {
  const wanted = nameWords(short);
  let index = 0;
  for (const word of nameWords(full)) if (word === wanted[index]) index++;
  return index === wanted.length;
}

// Names alone form this index; catalogue descriptions are never instructions or log data.
export const catalogueNames = [...new Set([...dishData, ...restaurantData].map(({ name }) => normalName(name)))]
  .sort((a, b) => b.length - a.length);
const foodWords = new Set(dishData.flatMap(({ name }) => nameWords(name)));
const qualifiers = new Set('veg nonveg vegetarian vegan jain light mild spicy hot sweet dessert meal food'.split(' '));

/** An unknown phrase containing one food word is still an unknown name. */
export function knownSearchName(text: string): boolean {
  const name = normalName(text);
  if (catalogueNames.some(full => full.includes(name))) return true;
  const tokens = nameWords(text);
  return tokens.length > 0 && tokens.every(word => foodWords.has(word) || qualifiers.has(word));
}
