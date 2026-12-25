import { eq, getTableColumns, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { db, type Db, type Tx } from '../db/client';
import { dishes, restaurants } from '../db/schema';
import { AppError } from './errors';
import { cartEta, distanceKm } from './eta';
import { checkDish, mergeRules } from './guardrails';
import { CartOut, DishOut, RestaurantOut } from './schemas';
import { ALLERGENS, DIETS, NO_RULES, type OrderRules, type Profile } from './types';

export const SearchInput = z.strictObject({
  query: z.string().trim().max(200).optional(),
  cuisine: z.string().trim().max(100).optional(),
  veg_only: z.boolean().optional(), max_price: z.number().int().nonnegative().optional(),
  min_spice: z.number().int().min(0).max(5).optional(), max_spice: z.number().int().min(0).max(5).optional(),
  min_rating: z.number().min(0).max(5).optional(), max_eta_minutes: z.number().int().nonnegative().optional(),
  include_closed: z.boolean().optional(), limit: z.number().int().min(1).max(50).optional(),
  diet: z.string().optional(), exclude_allergens: z.array(z.string()).optional(),
  max_total: z.number().int().nonnegative().optional(),
});
export type SearchInput = z.infer<typeof SearchInput>;

const filters = ['query', 'cuisine', 'max_price', 'max_total', 'min_spice', 'max_spice', 'min_rating', 'max_eta_minutes', 'include_closed'] as const;
export const SearchOut = z.object({
  restaurants: z.array(z.object({ restaurant: RestaurantOut, dishes: z.array(DishOut.extend({ eta_minutes: z.number().int().nonnegative() })).max(3) })).max(20),
  profile_rules: z.object({ diet: z.enum(DIETS), allergens: z.array(z.enum(ALLERGENS)) }),
  rules: CartOut.shape.rules, reason: z.string().nullable(), relax_filter: z.enum(filters).nullable(),
});
export type SearchOut = z.infer<typeof SearchOut>;

export const MenuOut = z.object({
  restaurant: RestaurantOut, dishes: z.array(DishOut.extend({ eta_minutes: z.number().int().nonnegative() })),
  hidden_by_reason: z.object({ DIET_BLOCKED: z.number().int().nonnegative(), ALLERGEN_BLOCKED: z.number().int().nonnegative() }),
});
export type MenuOut = z.infer<typeof MenuOut>;

const restaurantFields = {
  id: restaurants.id, name: restaurants.name, city: restaurants.city, cuisine: restaurants.cuisine,
  lat: restaurants.lat, lng: restaurants.lng, rating: restaurants.rating, open_hours: restaurants.open_hours,
  is_open: restaurants.is_open, price_band: restaurants.price_band,
};
type Restaurant = { [K in keyof typeof restaurantFields]: (typeof restaurants.$inferSelect)[K] };

// Shared database reads project only the fields that commerce is allowed to use.
export async function readCatalogue(conn: Db | Tx, where?: SQL) {
  const rows = await conn.select({ dish: getTableColumns(dishes), restaurant: restaurantFields })
    .from(dishes).innerJoin(restaurants, eq(dishes.restaurant_id, restaurants.id)).where(where).orderBy(dishes.id);
  return rows.map(({ dish, restaurant }) => ({
    dish: DishOut.parse({ ...dish, allergens: [...new Set([...dish.allergens, ...dish.extra_allergens])] }), restaurant,
  }));
}

export function restaurantOut(p: Profile, r: Restaurant): RestaurantOut {
  return RestaurantOut.parse({ ...r, summary: `${r.cuisine} food in ${r.city}.`, deliverable: r.city === p.city });
}

function queryWords(text: string): string[] {
  return text.replace(/['’]s\b/gi, '').match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
}

const aliases: Record<string, string> = { biriyani: 'biryani', briyani: 'biryani', panner: 'paneer' };
function normaliseWord(text: string): string {
  let word = text.toLowerCase();
  if (word.endsWith('ies')) word = `${word.slice(0, -3)}y`;
  else if (/(ches|shes|xes|zes|sses)$/.test(word)) word = word.slice(0, -2);
  else if (word !== 'ras' && word.endsWith('s') && !word.endsWith('ss')) word = word.slice(0, -1);
  return aliases[word] ?? word;
}

function words(text: string): string[] {
  return queryWords(text).map(normaliseWord);
}

function hasWords(text: string, query: string): boolean {
  const named = words(text);
  const tokens = new Set(named);
  const pairs = new Set(named.slice(1).map((word, i) => normaliseWord(named[i] + word)));
  const requested = words(query);
  for (let i = 0; i < requested.length; i++) {
    if (tokens.has(requested[i]) || pairs.has(requested[i])) continue;
    if (i + 1 < requested.length && tokens.has(normaliseWord(requested[i] + requested[i + 1]))) {
      i++;
      continue;
    }
    return false;
  }
  return true;
}

function restaurantMatches(name: string, query: string): boolean {
  const named = words(name);
  const requested = words(query);
  const numbers = named.filter((word) => /^\d+$/.test(word)).map(Number);
  return named.filter((word) => !/^\d+$/.test(word)).every((word) => requested.includes(word))
    && requested.filter((word) => /^\d+$/.test(word)).every((word) => numbers.includes(Number(word)));
}

const genericWords = new Set(words('food dish dishes meal something some good best nice tasty light lunch dinner breakfast snack order please for me a the with and in under near delivery halka khana kuch chahiye jaldi sasta accha from at an of by any want get restaurant place option options se ka ki ke wala wali mein से का की के वाला वाली में'));
const exclusionEnds = new Set(words('from at in by near se mein से में with'));
const spicyWords = new Set(['spicy', 'teekha', 'tikha', 'masaledar']);
const dessertWords = new Set(['sweet', 'dessert', 'meetha', 'mithai']);
const vegWords = new Set(['veg', 'vegetarian', 'shakahari']);
const modifiers = new Set([...spicyWords, ...dessertWords, 'mild', 'jain']);
type Catalogue = Awaited<ReturnType<typeof readCatalogue>>;

function readQuery(f: SearchInput, rows: Catalogue): { filters: SearchInput; jain: boolean } {
  // Unsupported ingredient exclusions must never become positive search terms.
  let excluding = false;
  const positive = queryWords(f.query ?? '').filter((word) => {
    const normalised = normaliseWord(word);
    if (normalised === 'without' || normalised === 'no') {
      excluding = true;
      return false;
    }
    if (exclusionEnds.has(normalised)) excluding = false;
    return !excluding;
  });
  const query = positive.join(' ');
  const named = new Set(rows.filter(({ restaurant }) => restaurantMatches(restaurant.name, query))
    .flatMap(({ restaurant }) => words(restaurant.name)));
  const dishWords = new Set(rows.filter(({ dish }) => hasWords(query, dish.name)).flatMap(({ dish }) => words(dish.name)));
  const surface = positive.filter((word) => !genericWords.has(normaliseWord(word)) || named.has(normaliseWord(word)) || dishWords.has(normaliseWord(word)));
  const tokens = surface.map(normaliseWord);
  const hints = tokens.filter((word) => !named.has(word));
  const food = tokens.filter((word) => !modifiers.has(word) || named.has(word));
  const dishFood = food.filter((word) => !named.has(word));
  const vegDish = dishFood.includes('veg') && dishFood.length > 1 && rows.some(({ dish }) => hasWords(dish.name, dishFood.join(' ')));
  const veg = !vegDish && hints.some((word) => vegWords.has(word));
  const remaining = surface.filter((word) => {
    const normalised = normaliseWord(word);
    return named.has(normalised) || (!modifiers.has(normalised) && !(veg && vegWords.has(normalised)));
  });
  return {
    filters: {
      ...f, query: remaining.join(' ') || undefined,
      min_spice: f.min_spice ?? (hints.some((word) => spicyWords.has(word)) ? 3 : undefined),
      max_spice: f.max_spice ?? (hints.includes('mild') ? 1 : undefined),
      veg_only: f.veg_only || veg,
      cuisine: f.cuisine || (hints.some((word) => dessertWords.has(word)) ? 'Desserts' : undefined),
    },
    jain: hints.includes('jain'),
  };
}

function textRank(dish: DishOut, r: Restaurant, query?: string): number {
  if (!query) return 1;
  if (hasWords(dish.name, query)) return 3;
  if (restaurantMatches(r.name, query)) {
    const name = new Set(words(r.name));
    const food = words(query).filter((word) => !name.has(word)).join(' ');
    if (!food || hasWords(dish.name, food)) return 2;
    return hasWords(r.cuisine, food) ? 1 : 0;
  }
  return hasWords(r.cuisine, query) ? 1 : 0;
}

function explainEmpty(p: Profile, f: SearchInput, baseRules: OrderRules, rows: Catalogue): Pick<SearchOut, 'reason' | 'relax_filter'> {
  if (f.query && !rows.some(({ dish, restaurant }) => textRank(dish, restaurant, f.query) > 0)) {
    return { reason: `No ${f.query} is sold in ${p.city}. Ask the user whether to try a different dish.`, relax_filter: 'query' };
  }
  const rules = mergeRules(baseRules, f);
  if (!f.include_closed && rows.some(({ dish, restaurant }) => matches(p, rules, { ...f, include_closed: true }, dish, restaurant))) {
    return { reason: `The matching restaurants in ${p.city} are closed.`, relax_filter: 'include_closed' };
  }
  const active = filters.filter((key) => f[key] !== undefined);
  const filter = active.find((key) => {
    const relaxed = { ...f, [key]: undefined };
    const safeRules = mergeRules(baseRules, relaxed);
    return rows.some(({ dish, restaurant }) => matches(p, safeRules, relaxed, dish, restaurant));
  }) ?? active[0] ?? 'query';
  return {
    relax_filter: filter,
    reason: `No matching dishes are available in ${p.city}. Ask the user whether to change ${filter}; keep your diet and allergen restrictions.`,
  };
}

function matches(p: Profile, rules: OrderRules, f: SearchInput, dish: DishOut, r: Restaurant): boolean {
  const km = distanceKm(p, r);
  return checkDish(p, rules, dish, { is_open: f.include_closed || r.is_open }).length === 0
    && textRank(dish, r, f.query) > 0
    && (!f.cuisine || hasWords(r.cuisine, f.cuisine))
    && (!f.veg_only || dish.veg_type === 'veg')
    && (f.max_price === undefined || dish.price <= f.max_price)
    && (rules.maxTotal === null || dish.price <= rules.maxTotal)
    && (f.min_spice === undefined || dish.spice_level >= f.min_spice)
    && (f.max_spice === undefined || dish.spice_level <= f.max_spice)
    && (f.min_rating === undefined || (r.rating >= f.min_rating && dish.rating >= f.min_rating))
    && (f.max_eta_minutes === undefined || cartEta([dish.prep_minutes], km) <= f.max_eta_minutes);
}

export async function searchRestaurants(p: Profile, f: SearchInput): Promise<SearchOut> {
  const parsed = SearchInput.safeParse(f);
  if (!parsed.success) throw new AppError('INVALID_INPUT', 'Invalid search filters.', 'Check the search limits.');
  const rows = await readCatalogue(db, eq(restaurants.city, p.city));
  const query = readQuery(parsed.data, rows);
  f = query.filters;
  const baseRules = mergeRules(NO_RULES, query.jain ? { diet: 'jain' } : {});
  const rules = mergeRules(baseRules, f);
  const found = rows.filter(({ dish, restaurant }) => matches(p, rules, f, dish, restaurant))
    .map(({ dish, restaurant }) => ({ dish, restaurant, rank: textRank(dish, restaurant, f.query), eta: cartEta([dish.prep_minutes], distanceKm(p, restaurant)) }));
  found.sort((a, b) => b.rank - a.rank || b.dish.rating - a.dish.rating || a.eta - b.eta || a.dish.id.localeCompare(b.dish.id));
  const groups = new Map<string, typeof found>();
  for (const row of found) {
    const group = groups.get(row.restaurant.id) ?? [];
    group.push(row);
    groups.set(row.restaurant.id, group);
  }
  const ranked = [...groups.values()].sort((a, b) => b[0].rank - a[0].rank
    || b[0].restaurant.rating - a[0].restaurant.rating
    || Math.min(...a.map((r) => r.eta)) - Math.min(...b.map((r) => r.eta))
    || a[0].restaurant.id.localeCompare(b[0].restaurant.id));
  const result: SearchOut = {
    restaurants: ranked.slice(0, Math.min(f.limit ?? 8, 20)).map((group) => ({
      restaurant: restaurantOut(p, group[0].restaurant),
      dishes: group.slice(0, 3).map(({ dish, eta }) => ({ ...dish, eta_minutes: eta })),
    })),
    profile_rules: { diet: p.diet, allergens: p.allergens },
    rules: { diets: rules.diets, allergens: rules.allergens, max_total: rules.maxTotal },
    reason: null, relax_filter: null,
  };
  if (found.length === 0) Object.assign(result, explainEmpty(p, f, baseRules, rows));
  return result;
}

export async function getMenu(p: Profile, restaurantId: string): Promise<MenuOut> {
  const [r] = await db.select(restaurantFields).from(restaurants).where(eq(restaurants.id, restaurantId));
  if (!r) throw new AppError('NOT_FOUND', 'Restaurant not found.', 'Choose a restaurant from search.');
  const rows = await readCatalogue(db, eq(restaurants.id, restaurantId));
  const hidden = { DIET_BLOCKED: 0, ALLERGEN_BLOCKED: 0 };
  const safe: MenuOut['dishes'] = [];
  for (const { dish } of rows) {
    const violations = checkDish(p, NO_RULES, dish, { is_open: true });
    if (violations.length === 0) safe.push({ ...dish, eta_minutes: cartEta([dish.prep_minutes], distanceKm(p, r)) });
    for (const code of new Set(violations.map((v) => v.code))) {
      if (code !== 'RESTAURANT_CLOSED') hidden[code]++;
    }
  }
  return { restaurant: restaurantOut(p, r), dishes: safe, hidden_by_reason: hidden };
}
