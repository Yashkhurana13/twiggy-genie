import { AppError } from './errors';
import { ALLERGENS, CITIES, DIETS, type Allergen, type City, type Diet } from './types';

const allergenAliases: Record<string, Allergen[]> = {
  ...Object.fromEntries(ALLERGENS.map((word) => [word, [word]])),
  nuts: ['peanut', 'tree_nut'], nut: ['peanut', 'tree_nut'],
  peanuts: ['peanut'], groundnut: ['peanut'], groundnuts: ['peanut'], moongfali: ['peanut'],
  'tree nut': ['tree_nut'], 'tree nuts': ['tree_nut'], 'tree-nut': ['tree_nut'],
  milk: ['dairy'], lactose: ['dairy'], prawn: ['shellfish'], prawns: ['shellfish'],
  shrimp: ['shellfish'], wheat: ['gluten'], eggs: ['egg'], soya: ['soy'],
};
const dietAliases: Record<string, Diet> = {
  ...Object.fromEntries(DIETS.map((word) => [word, word])),
  vegetarian: 'veg', 'non-veg': 'nonveg', 'non-vegetarian': 'nonveg',
  'non veg': 'nonveg', 'non vegetarian': 'nonveg', egg: 'eggetarian',
};
const cityAliases: Record<string, City> = {
  ...Object.fromEntries(CITIES.map((city) => [city.toLowerCase(), city])),
  bangalore: 'Bengaluru', bombay: 'Mumbai', madras: 'Chennai', 'new delhi': 'Delhi',
};

function lookup<T>(aliases: Record<string, T>, word: string, kind: string): T {
  const key = word.trim().toLowerCase();
  if (!Object.hasOwn(aliases, key)) {
    throw new AppError('INVALID_INPUT', `Unknown ${kind}.`, `Choose a supported ${kind}.`);
  }
  return aliases[key];
}

export function normaliseAllergens(words: string[]): Allergen[] {
  return [...new Set(words.flatMap((word) => lookup(allergenAliases, word, 'allergen')))];
}

export function normaliseDiet(word: string): Diet {
  return lookup(dietAliases, word, 'diet');
}

export function normaliseCity(word: string): City {
  return lookup(cityAliases, word, 'city');
}
