import { normaliseAllergens, normaliseDiet } from './allergens';
import { AppError } from './errors';
import type { Allergen, Diet, OrderRules, Profile } from './types';

export type DishFacts = {
  veg_type: 'veg' | 'egg' | 'nonveg';
  jain_friendly: boolean;
  allergens: Allergen[];
};
export type Violation = {
  code: 'DIET_BLOCKED' | 'ALLERGEN_BLOCKED' | 'RESTAURANT_CLOSED';
  message: string;
};
export type OrderRulesInput = { diet?: string; exclude_allergens?: string[]; max_total?: number };

export function dietAllows(diet: Diet, dish: DishFacts): boolean {
  switch (diet) {
    case 'veg': return dish.veg_type === 'veg';
    case 'jain': return dish.jain_friendly;
    case 'eggetarian': return dish.veg_type !== 'nonveg';
    case 'nonveg': return true;
  }
}

export function checkDish(
  profile: Profile,
  rules: OrderRules,
  dish: DishFacts,
  restaurant: { is_open: boolean },
): Violation[] {
  const violations: Violation[] = [];
  const diets = [profile.diet, ...rules.diets];
  if (diets.some((diet) => !dietAllows(diet, dish))) {
    violations.push({ code: 'DIET_BLOCKED', message: 'This dish does not satisfy all your diet rules.' });
  }
  for (const allergen of new Set([...profile.allergens, ...rules.allergens])) {
    if (dish.allergens.includes(allergen)) {
      violations.push({ code: 'ALLERGEN_BLOCKED', message: `This dish contains ${allergen}.` });
    }
  }
  if (!restaurant.is_open) {
    violations.push({ code: 'RESTAURANT_CLOSED', message: 'This restaurant is closed.' });
  }
  return violations;
}

export function mergeRules(current: OrderRules, input: OrderRulesInput): OrderRules {
  if (input.max_total !== undefined && (!Number.isInteger(input.max_total) || input.max_total < 0)) {
    throw new AppError('INVALID_INPUT', 'max_total must be a nonnegative whole number of rupees.', 'Choose a whole-rupee budget.');
  }
  const diets = input.diet === undefined ? [] : [normaliseDiet(input.diet)];
  const allergens = normaliseAllergens(input.exclude_allergens ?? []);
  return {
    diets: [...new Set([...current.diets, ...diets])],
    allergens: [...new Set([...current.allergens, ...allergens])],
    maxTotal: input.max_total ?? current.maxTotal,
  };
}
