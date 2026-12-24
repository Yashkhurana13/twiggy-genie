import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { checkDish, dietAllows, mergeRules, type DishFacts } from '@/core/guardrails';
import { DishOut } from '@/core/schemas';
import { ALLERGENS, DIETS, NO_RULES, type Diet, type Profile } from '@/core/types';

const profile: Profile = {
  userId: 'user-1', name: 'Customer', diet: 'nonveg', allergens: [], defaultBudget: null,
  city: 'Bengaluru', lat: 12.97, lng: 77.59, addressText: 'Home',
};
const veg: DishFacts = { veg_type: 'veg', jain_friendly: false, allergens: [] };
const egg: DishFacts = { veg_type: 'egg', jain_friendly: false, allergens: ['egg'] };
const chicken: DishFacts = { veg_type: 'nonveg', jain_friendly: false, allergens: [] };
const jain: DishFacts = { veg_type: 'veg', jain_friendly: true, allergens: [] };
const open = { is_open: true };

describe('dietAllows', () => {
  it.each<{ diet: Diet; allowed: boolean[] }>([
    { diet: 'veg', allowed: [true, false, false, true] },
    { diet: 'jain', allowed: [false, false, false, true] },
    { diet: 'eggetarian', allowed: [true, true, false, true] },
    { diet: 'nonveg', allowed: [true, true, true, true] },
  ])('$diet against veg, egg, nonveg and Jain dishes', ({ diet, allowed }) => {
    expect([veg, egg, chicken, jain].map((dish) => dietAllows(diet, dish))).toEqual(allowed);
  });
});

describe('checkDish', () => {
  it('intersects a Jain profile with an eggetarian rule', () => {
    const rules = { ...NO_RULES, diets: ['eggetarian' as const] };
    const customer = { ...profile, diet: 'jain' as const };
    expect(checkDish(customer, rules, jain, open)).toEqual([]);
    for (const dish of [veg, egg, chicken]) {
      expect(checkDish(customer, rules, dish, open)).toContainEqual({
        code: 'DIET_BLOCKED', message: expect.any(String),
      });
    }
  });

  it('blocks chicken for a nonveg profile with a veg order rule', () => {
    const rules = { ...NO_RULES, diets: ['veg' as const] };
    expect(checkDish(profile, rules, chicken, open)).toContainEqual({
      code: 'DIET_BLOCKED', message: expect.any(String),
    });
    expect(checkDish(profile, rules, veg, open)).toEqual([]);
  });

  it('blocks a Chicken Kathi Roll for its egg allergen despite its nonveg type', () => {
    const roll: DishFacts = { ...chicken, allergens: ['egg'] };
    expect(checkDish({ ...profile, allergens: ['egg'] }, NO_RULES, roll, open)).toEqual([
      { code: 'ALLERGEN_BLOCKED', message: expect.stringContaining('egg') },
    ]);
  });

  it('returns every diet, allergen and closed restaurant violation together', () => {
    const violations = checkDish(
      { ...profile, diet: 'veg', allergens: ['egg'] },
      { diets: ['jain'], allergens: ['dairy'], maxTotal: null },
      { ...chicken, allergens: ['egg', 'dairy'] },
      { is_open: false },
    );
    expect(violations.map(({ code }) => code)).toEqual(expect.arrayContaining([
      'DIET_BLOCKED', 'ALLERGEN_BLOCKED', 'RESTAURANT_CLOSED',
    ]));
    const messages = violations.map(({ message }) => message).join(' ');
    expect(messages).toContain('egg');
    expect(messages).toContain('dairy');
    for (const { message } of violations) expect(message.length).toBeGreaterThan(0);
  });

  it('leaves the profile, rules, dish and restaurant unchanged', () => {
    const inputs = [profile, NO_RULES, veg, open] as const;
    const before = structuredClone(inputs);
    checkDish(...inputs);
    expect(inputs).toEqual(before);
  });

  it('enforces every diet and allergen across all 3,000 catalogue dishes', () => {
    const dishes = DishOut.array().parse(JSON.parse(readFileSync(new URL('../../data/dishes.json', import.meta.url), 'utf8')));
    expect(dishes).toHaveLength(3000);
    const failures: string[] = [];
    let combinations = 0;
    let passing = 0;
    for (const row of dishes) {
      const dish: DishFacts = {
        ...row, allergens: row.name.startsWith('Fish Fry') ? [...row.allergens, 'fish'] : row.allergens,
      };
      const allowed: Record<Diet, boolean> = {
        veg: dish.veg_type === 'veg', jain: dish.jain_friendly,
        eggetarian: dish.veg_type !== 'nonveg', nonveg: true,
      };
      for (const diet of DIETS) {
        for (const allergen of ALLERGENS) {
          combinations++;
          const safe = allowed[diet] && !dish.allergens.includes(allergen);
          const fromProfile = checkDish({ ...profile, diet, allergens: [allergen] }, NO_RULES, dish, open);
          const fromRules = checkDish(profile, { diets: [diet], allergens: [allergen], maxTotal: null }, dish, open);
          if ((fromProfile.length === 0) !== safe || (fromRules.length === 0) !== safe) {
            failures.push(`${row.id}: ${diet}, ${allergen}`);
          }
          if (fromProfile.length === 0) passing++;
        }
      }
    }
    expect(combinations).toBe(96_000);
    expect(passing).toBeGreaterThan(0);
    expect(failures).toEqual([]);
  });
});

describe('mergeRules', () => {
  it('normalises aliases and adds diets and allergens without relaxing existing rules', () => {
    const current = { diets: ['jain' as const], allergens: ['peanut' as const], maxTotal: 500 };
    const input = { diet: 'egg', exclude_allergens: ['nuts', 'milk', 'peanuts'], max_total: 700 };
    const before = structuredClone({ current, input });
    expect(mergeRules(current, input)).toEqual({
      diets: ['jain', 'eggetarian'], allergens: ['peanut', 'tree_nut', 'dairy'], maxTotal: 700,
    });
    expect({ current, input }).toEqual(before);
  });

  it('preserves omitted limits and deduplicates repeated rules', () => {
    const current = { diets: ['veg' as const], allergens: ['dairy' as const], maxTotal: 500 };
    expect(mergeRules(current, {})).toEqual(current);
    expect(mergeRules(current, { diet: 'vegetarian', exclude_allergens: ['milk'] })).toEqual(current);
  });

  it('replaces max_total even when the new cap is zero', () => {
    expect(mergeRules({ ...NO_RULES, maxTotal: 500 }, { max_total: 0 }).maxTotal).toBe(0);
  });

  it.each([
    { diet: 'vegan' }, { exclude_allergens: ['unknown'] },
    { max_total: -1 }, { max_total: 1.5 }, { max_total: NaN }, { max_total: Infinity },
  ])('rejects invalid rule input %j', (input) => {
    expect(() => mergeRules(NO_RULES, input)).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }));
  });
});
