import { describe, expect, it } from 'vitest';
import { normaliseAllergens, normaliseCity, normaliseDiet } from '@/core/allergens';
import { AppError } from '@/core/errors';
import { allergenVocabulary } from '../helpers/allergen-vocabulary';
import { DishOut } from '@/core/schemas';
import { dish } from '../components/fixtures';

describe('normaliseAllergens', () => {
  it.each(Object.entries(allergenVocabulary))('normalises profile aliases to %s', (allergen, aliases) => {
    for (const alias of aliases) expect(normaliseAllergens([alias]), alias).toEqual([allergen]);
  });
  it('normalises peanut butter as peanut without inferring dairy', () => {
    expect(normaliseAllergens(['peanut butter'])).toEqual(['peanut']);
  });
  it('keeps catalogue and stored dish allergen values canonical', () => {
    for (const aliases of Object.values(allergenVocabulary)) {
      for (const alias of aliases) {
        if (['peanut', 'tree_nut', 'dairy', 'gluten', 'soy', 'egg', 'shellfish', 'fish'].includes(alias)) continue;
        expect(DishOut.safeParse({ ...dish, allergens: [alias] }).success, alias).toBe(false);
      }
    }
  });
  it.each([
    [['nuts'], ['peanut', 'tree_nut']],
    [['Milk'], ['dairy']],
    [['prawn'], ['shellfish']],
    [['wheat'], ['gluten']],
    [['groundnut'], ['peanut']],
    [['moongfali'], ['peanut']],
    [['tree nuts', 'peanuts', 'lactose', 'prawns'], ['tree_nut', 'peanut', 'dairy', 'shellfish']],
    [['peanut', 'peanuts', 'nuts'], ['peanut', 'tree_nut']],
    [[], []],
    [['soy', 'egg', 'fish', 'gluten', 'tree_nut'], ['soy', 'egg', 'fish', 'gluten', 'tree_nut']],
  ])('normalises %j', (words, expected) => {
    expect(normaliseAllergens(words)).toEqual(expected);
  });

  it.each(['xyz', '', 'peanut chikki'])('rejects unknown allergen %s', (word) => {
    expect(() => normaliseAllergens([word])).toThrow(AppError);
    expect(() => normaliseAllergens([word])).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }));
  });
});

it.each([
  ['vegetarian', 'veg'], ['non-veg', 'nonveg'], ['non-vegetarian', 'nonveg'],
  ['egg', 'eggetarian'], [' VEG ', 'veg'], ['Jain', 'jain'], ['eggetarian', 'eggetarian'],
])('normalises diet %s', (word, expected) => {
  expect(normaliseDiet(word)).toBe(expected);
});

it.each([
  ['Bangalore', 'Bengaluru'], ['Bombay', 'Mumbai'], ['Madras', 'Chennai'],
  ['New Delhi', 'Delhi'], [' hyDERabad ', 'Hyderabad'], ['PUNE', 'Pune'],
  ['BENGALURU', 'Bengaluru'], ['mumbai', 'Mumbai'], ['Delhi', 'Delhi'], ['Chennai', 'Chennai'],
])('normalises city %s', (word, expected) => {
  expect(normaliseCity(word)).toBe(expected);
});

it('rejects unknown diets and cities with recovery guidance', () => {
  for (const run of [() => normaliseDiet('vegan'), () => normaliseCity('Atlantis')]) {
    expect(run).toThrow(expect.objectContaining({ code: 'INVALID_INPUT', nextStep: expect.any(String) }));
  }
});
