import { AppError } from './errors';
import { ALLERGENS, CITIES, DIETS, type Allergen, type City, type Diet } from './types';

const allergenNames: Record<string, Allergen[]> = {
  ...Object.fromEntries(ALLERGENS.map((word) => [word, [word]])),
  nuts: ['peanut', 'tree_nut'], nut: ['peanut', 'tree_nut'],
  peanuts: ['peanut'], groundnut: ['peanut'], groundnuts: ['peanut'], moongfali: ['peanut'],
  'tree nut': ['tree_nut'], 'tree nuts': ['tree_nut'], 'tree-nut': ['tree_nut'],
  milk: ['dairy'], lactose: ['dairy'], prawn: ['shellfish'], prawns: ['shellfish'],
  shrimp: ['shellfish'], wheat: ['gluten'], eggs: ['egg'], soya: ['soy'],
  mungfali: ['peanut'], moongphali: ['peanut'], singdana: ['peanut'], मूंगफली: ['peanut'],
  cashew: ['tree_nut'], cashews: ['tree_nut'], kaju: ['tree_nut'],
  almond: ['tree_nut'], almonds: ['tree_nut'], badam: ['tree_nut'],
  walnut: ['tree_nut'], walnuts: ['tree_nut'], akhrot: ['tree_nut'],
  pistachio: ['tree_nut'], pistachios: ['tree_nut'], pista: ['tree_nut'],
  hazelnut: ['tree_nut'], hazelnuts: ['tree_nut'],
  काजू: ['tree_nut'], बादाम: ['tree_nut'], अखरोट: ['tree_nut'], पिस्ता: ['tree_nut'],
  cheese: ['dairy'], paneer: ['dairy'], butter: ['dairy'], ghee: ['dairy'], curd: ['dairy'],
  yogurt: ['dairy'], yoghurt: ['dairy'], cream: ['dairy'], makhan: ['dairy'], malai: ['dairy'],
  dahi: ['dairy'], doodh: ['dairy'], dudh: ['dairy'], दूध: ['dairy'],
  पनीर: ['dairy'], दही: ['dairy'], घी: ['dairy'], मक्खन: ['dairy'], मलाई: ['dairy'],
  anda: ['egg'], ande: ['egg'], andaa: ['egg'], अंडा: ['egg'], अंडे: ['egg'], अण्डा: ['egg'],
  machli: ['fish'], machhli: ['fish'], machhi: ['fish'], macchi: ['fish'], मछली: ['fish'], मच्छी: ['fish'],
  jhinga: ['shellfish'], jhinge: ['shellfish'], crab: ['shellfish'], lobster: ['shellfish'], kekda: ['shellfish'],
  झींगा: ['shellfish'], झींगे: ['shellfish'], केकड़ा: ['shellfish'],
  atta: ['gluten'], maida: ['gluten'], sooji: ['gluten'], suji: ['gluten'], rava: ['gluten'], barley: ['gluten'],
  गेहूं: ['gluten'], गेहूँ: ['gluten'], आटा: ['gluten'], मैदा: ['gluten'], सूजी: ['gluten'], ग्लूटेन: ['gluten'],
  soyabean: ['soy'], soybean: ['soy'], tofu: ['soy'], सोया: ['soy'],
};

// Nut butters name the nut, not dairy. Longest-phrase matching in chat consumes
// the whole name; profile input uses the same canonical mapping.
export const allergenAliases: Record<string, Allergen[]> = {
  ...allergenNames,
  ...Object.fromEntries(Object.entries(allergenNames)
    .filter(([, allergens]) => allergens.every(allergen => allergen === 'peanut' || allergen === 'tree_nut'))
    .map(([name, allergens]) => [`${name} butter`, allergens])),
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
