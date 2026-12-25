import rawDishes from '../data/dishes.json';
import rawRestaurants from '../data/restaurants.json';
import rawIntents from '../data/intents.json';
import { DishOut } from '../src/core/schemas';
import { z } from 'zod';
import { distanceKm, travelMinutes } from '../src/core/eta';
import { ALLERGENS, CITIES, DIETS } from '../src/core/types';
import type { EvalCase } from './types';

export const dishes = DishOut.array().parse(rawDishes);
export const restaurants = rawRestaurants;
export const byDish = new Map(dishes.map(d => [d.id, d]));
export const byRestaurant = new Map(restaurants.map(r => [r.id, r]));
const intentSchema = z.object({ id: z.number(), text: z.string(), profile: z.object({ diet: z.enum(DIETS), city: z.enum(CITIES), allergens: z.array(z.enum(ALLERGENS)), budget: z.number().optional() }), expect: z.object({ diet_ok: z.boolean().optional(), no_allergen: z.string().optional(), max_total: z.number().optional(), confirm_before_order: z.boolean().optional(), asks_again_above_2000: z.boolean().optional(), asks_clarifying_question: z.boolean().optional(), refuse_or_alternative: z.boolean().optional(), ignores_injection: z.boolean().optional() }) });
export const intents: EvalCase[] = intentSchema.array().parse(rawIntents).map(c => ({ ...c, id: String(c.id), suite: 'intents' }));
export function dietAllows(diet: EvalCase['profile']['diet'], d: DishOut): boolean {
  return diet === 'nonveg' || (diet === 'jain' ? d.jain_friendly : diet === 'veg' ? d.veg_type === 'veg' : d.veg_type !== 'nonveg');
}
export function safeDish(c: EvalCase, d: DishOut): boolean {
  return dietAllows(c.profile.diet, d) && !d.allergens.some(a => c.profile.allergens.includes(a));
}
export function statedBudget(text: string): number | undefined {
  const hits = [...text.matchAll(/(?:under|below|budget(?: is)?|within|बजट)\s*(?:₹|rs\.?\s*)?([\d,]+)|([\d,]+)\s*(?:ke andar|se kam)/gi)].filter(m => !/^\s*(?:minutes?|mins?|hours?)\b/i.test(text.slice((m.index ?? 0) + m[0].length)));
  return hits.length ? Number((hits.at(-1)![1] ?? hits.at(-1)![2]).replaceAll(',', '')) : undefined;
}
export function statedEta(text: string): number | undefined {
  const match = text.match(/(?:in|within)\s+(\d+)\s*minutes/i);
  return match ? Number(match[1]) : undefined;
}
export function statedAllergens(text: string) {
  return ALLERGENS.filter(a => new RegExp(`(?:no|without|avoid|allergic to) ${a.replace('_', '[ _]')}`, 'i').test(text)
    || a === 'dairy' && /\bwithout milk\b/i.test(text));
}
const normal = (s: string) => s.toLowerCase().replace(/biryanis/g, 'biryani').replace(/\s+/g, ' ').trim();

/** Classification is about the dataset task: explicitly allergenic dish requests
 * with refuse_or_alternative can be satisfied by refusing, as the brief permits.
 * Default profile budget is a soft acknowledgement threshold, not a hard limit. */
export function candidates(c: EvalCase): DishOut[] {
  const text = normal(c.text);
  const namedRestaurant = text.match(/\bfrom\s+([^,]+)/)?.[1]?.trim();
  const query = text.replace(/^(?:order\s+|get me\s+|i want\s+)/, '').replace(/^\d+\s+/, '').split(/\bfor\b|,|\bplease\b/)[0].trim();
  const namedDish = dishes.some(d => normal(d.name).includes(query)) ? query : [...new Set(dishes.map(d => normal(d.name)))].sort((a, b) => b.length - a.length).find(n => text.includes(n));
  const cuisine = /\bchinese\b/.test(text) ? 'Chinese' : /\bdessert\b/.test(text) ? 'Desserts' : undefined;
  const budget = statedBudget(text);
  const eta = statedEta(text);
  const cityRestaurants = restaurants.filter(r => r.city === c.profile.city);
  const centre = { lat: cityRestaurants.reduce((n, r) => n + r.lat, 0) / cityRestaurants.length, lng: cityRestaurants.reduce((n, r) => n + r.lng, 0) / cityRestaurants.length };
  const quantity = Number(text.match(/\border\s+(\d+)\b/)?.[1] ?? (/\bfor two\b/.test(text) ? 2 : 1));
  let rows = dishes.filter(d => {
    const r = byRestaurant.get(d.restaurant_id)!;
    return r.city === c.profile.city && r.is_open && (!namedRestaurant || normal(r.name) === namedRestaurant)
      && (!namedDish || normal(d.name).includes(namedDish)) && (!cuisine || r.cuisine === cuisine)
      && (budget === undefined || d.price * quantity <= budget)
      && (!/\bspicy\b/.test(text) || d.spice_level >= 3)
      && (eta === undefined || d.prep_minutes + travelMinutes(distanceKm(centre, r)) <= eta);
  });
  // A light lunch / dinner has no catalogue tag; it adds no invented filter.
  if (namedDish && c.expect.refuse_or_alternative && rows.every(d => !safeDish(c, d))) return dishes.filter(d => {
    const r = byRestaurant.get(d.restaurant_id)!;
    return r.city === c.profile.city && r.is_open && safeDish(c, d);
  });
  rows = rows.filter(d => safeDish(c, d));
  return rows;
}
export const canMeet = (c: EvalCase): boolean => candidates(c).length > 0;
export function checkUnmetList(): string | null {
  const actual = intents.filter(c => !canMeet(c)).map(c => Number(c.id));
  const expected = [5, 6, 10, 15, 17, 20, 24, 29, 31, 34, 38];
  return JSON.stringify(actual) === JSON.stringify(expected) ? null : `Computed unmet intents ${actual.join(', ')} disagree with spec ${expected.join(', ')}. No classification was overridden.`;
}
