import { eq, getTableColumns, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { db, type Db, type Tx } from '../db/client';
import { dishes, restaurants } from '../db/schema';
import { AppError } from './errors';
import { allergenAliases } from './allergens';
import { cartEta, distanceKm } from './eta';
import { checkDish, mergeRules } from './guardrails';
import { CartOut, DishOut, RestaurantOut } from './schemas';
import { ALLERGENS, DIETS, NO_RULES, type OrderRules, type Profile } from './types';
import { foodCategory, matchesCategory } from './food-categories';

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
  rules: CartOut.shape.rules,
  reason: z.string().nullable().describe('Explains empty results or a fallback with results; check restaurants to determine whether dishes were found.'),
  relax_filter: z.enum(filters).nullable(),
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
  return text.replace(/['’]s\b/gi, '').replace(/\)s\b/gi, ')').match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
}

const aliases = new Map([['biriyani', 'biryani'], ['briyani', 'biryani'], ['panner', 'paneer']]);
function normaliseWord(text: string): string {
  let word = text.toLowerCase();
  if (word.endsWith('ies')) word = `${word.slice(0, -3)}y`;
  else if (/(ches|shes|xes|zes|sses)$/.test(word)) word = word.slice(0, -2);
  else if (word !== 'ras' && word.endsWith('s') && !word.endsWith('ss')) word = word.slice(0, -1);
  return aliases.get(word) ?? word;
}

function words(text: string): string[] {
  return queryWords(text).map(normaliseWord);
}

export function hasWords(text: string, query: string): boolean {
  const named = words(text);
  const tokens = new Set([...named, ...queryWords(text).map(word => normaliseWord(`${word}s`))]);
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
const occasionWords = new Set(words('office party home house team family friends kids guests tonight today now ghar daftar dosto'));
const exclusionEnds = new Set(words('from at in by near se mein से में with'));
const spicyWords = new Set(['spicy', 'teekha', 'tikha', 'masaledar']);
const dessertWords = new Set(['sweet', 'dessert', 'meetha', 'mithai']);
const vegWords = new Set(['veg', 'vegetarian', 'shakahari']);
const modifiers = new Set([...spicyWords, ...dessertWords, 'mild', 'jain']);
const quantityWords = new Set(words('one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty ek do teen char paanch plate plates portion portions serving servings log people'));
type Catalogue = Awaited<ReturnType<typeof readCatalogue>>;

function withoutQuantities(tokens: string[], rows: Catalogue): string[] {
  const protectedIndices = new Set<number>();
  const requested = tokens.map(normaliseWord);
  for (let i = 1; i < requested.length; i++) {
    const previous = requested[i - 1];
    if (/^\d+$/.test(requested[i]) && (protectedIndices.has(i - 1)
      || (/^[\p{L}\p{M}]+$/u.test(previous) && !genericWords.has(previous) && !quantityWords.has(previous) && !modifiers.has(previous)))) protectedIndices.add(i);
  }
  for (const name of new Set(rows.map(({ restaurant }) => restaurant.name))) {
    const named = words(name).filter(word => !/^\d+$/.test(word));
    for (let i = 0; i < requested.length; i++) {
      if (!named.length || !named.every((word, j) => requested[i + j] === word)) continue;
      let end = i + named.length;
      // Preserve the restaurant's number (and conflicting trailing numbers), not an earlier quantity.
      while (end < requested.length && /^\d+$/.test(requested[end])) end++;
      for (let j = i; j < end; j++) protectedIndices.add(j);
    }
  }
  return tokens.filter((word, i) => protectedIndices.has(i)
    || (!quantityWords.has(normaliseWord(word)) && !/^(?:\d+|x\d+|\d+x)$/i.test(word)));
}

function withoutRestaurant(query: string, name: string): string {
  const surface = queryWords(query);
  const requested = surface.map(normaliseWord);
  const named = words(name);
  const start = requested.findIndex((_, i) => named.every((word, j) => requested[i + j] === word));
  if (start >= 0) return [...surface.slice(0, start), ...surface.slice(start + named.length)].join(' ');
  // The existing numberless restaurant lookup also accepts names such as "Dosa Junction".
  for (const word of named) {
    const i = requested.indexOf(word);
    if (i >= 0) { requested.splice(i, 1); surface.splice(i, 1); }
  }
  return surface.join(' ');
}

function readQuery(f: SearchInput, rows: Catalogue): { filters: SearchInput; jain: boolean; named: Restaurant[]; excluded: string[] } {
  const category = foodCategory(f.query ?? '');
  // Unsupported ingredient exclusions must never become positive search terms.
  let excluding = false;
  const excluded: string[] = [];
  const positive = withoutQuantities(queryWords(f.query ?? '').filter((word, i, tokens) => {
    const normalised = normaliseWord(word);
    if (['without', 'no', 'bina', 'बिना'].includes(normalised)) {
      if (tokens[i + 1]) excluded.push(tokens[i + 1]);
      excluding = true;
      return false;
    }
    if (exclusionEnds.has(normalised)) excluding = false;
    return !excluding;
  }), rows);
  const query = positive.join(' ');
  const namedRestaurants = [...new Map(rows.filter(({ restaurant }) => restaurantMatches(restaurant.name, query))
    .map(({ restaurant }) => [restaurant.id, restaurant])).values()];
  const named = new Set(namedRestaurants.flatMap(restaurant => words(restaurant.name)));
  const dishWords = new Set(rows.filter(({ dish }) => hasWords(query, dish.name)).flatMap(({ dish }) => words(dish.name)));
  // A retained restaurant number also protects its preceding name word, even for an unknown restaurant.
  const surface = positive.filter((word, i) => (!genericWords.has(normaliseWord(word))
    && (!occasionWords.has(normaliseWord(word)) || /^\d+$/.test(positive[i + 1] ?? '')))
    || named.has(normaliseWord(word)) || dishWords.has(normaliseWord(word)));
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
      ...f, query: category ?? (remaining.join(' ') || undefined),
      min_spice: f.min_spice ?? (hints.some((word) => spicyWords.has(word)) ? 3 : undefined),
      max_spice: f.max_spice ?? (hints.includes('mild') ? 1 : undefined),
      veg_only: f.veg_only || veg,
      cuisine: f.cuisine || (!category && hints.some((word) => dessertWords.has(word)) ? 'Desserts' : undefined),
    },
    jain: hints.includes('jain'),
    named: namedRestaurants,
    excluded,
  };
}

function textRank(dish: DishOut, r: Restaurant, query?: string, partial = false): number {
  if (!query) return 1;
  const category = foodCategory(query);
  if (category) return matchesCategory(dish.name, category) ? 3 : 0;
  if (partial) {
    const food = restaurantMatches(r.name, query) ? withoutRestaurant(query, r.name) : query;
    const terms = words(food);
    const matched = new Set<string>();
    for (let i = 0; i < terms.length; i++) {
      if (hasWords(dish.name, terms[i])) matched.add(terms[i]);
      else if (i + 1 < terms.length && hasWords(dish.name, `${terms[i]} ${terms[i + 1]}`)) {
        matched.add(terms[i]).add(terms[++i]);
      }
    }
    const count = matched.size;
    const base = dish.name.replace(/\s*\([^)]*\)\s*$/, '');
    return count ? count * 2 + Number(hasWords(food, base)) : 0;
  }
  if (hasWords(dish.name, query)) return 3;
  if (restaurantMatches(r.name, query)) {
    const food = withoutRestaurant(query, r.name);
    if (!food || hasWords(dish.name, food)) return 2;
    return hasWords(r.cuisine, food) ? 1 : 0;
  }
  return hasWords(r.cuisine, query) ? 1 : 0;
}

function explainEmpty(p: Profile, f: SearchInput, baseRules: OrderRules, rows: Catalogue, partial = false): Pick<SearchOut, 'reason' | 'relax_filter'> {
  if (f.query && !rows.some(({ dish, restaurant }) => textRank(dish, restaurant, f.query, partial) > 0)) {
    return { reason: `No ${f.query} is sold in ${p.city}. Ask the user whether to try a different dish.`, relax_filter: 'query' };
  }
  const rules = mergeRules(baseRules, f);
  if (!f.include_closed && rows.some(({ dish, restaurant }) => matches(p, rules, { ...f, include_closed: true }, dish, restaurant, partial))) {
    return { reason: `The matching restaurants in ${p.city} are closed.`, relax_filter: 'include_closed' };
  }
  const active = filters.filter((key) => f[key] !== undefined);
  const filter = active.find((key) => {
    const relaxed = { ...f, [key]: undefined };
    const safeRules = mergeRules(baseRules, relaxed);
    return rows.some(({ dish, restaurant }) => matches(p, safeRules, relaxed, dish, restaurant, partial));
  }) ?? active[0] ?? 'query';
  return {
    relax_filter: filter,
    reason: `No matching dishes are available in ${p.city}. Ask the user whether to change ${filter}; keep your diet and allergen restrictions.`,
  };
}

export function matches(p: Profile, rules: OrderRules, f: SearchInput, dish: DishOut, r: Restaurant, partial = false): boolean {
  const km = distanceKm(p, r);
  return checkDish(p, rules, dish, { is_open: f.include_closed || r.is_open }).length === 0
    && textRank(dish, r, f.query, partial) > 0
    && (!f.cuisine || hasWords(r.cuisine, f.cuisine))
    && (!f.veg_only || dish.veg_type === 'veg')
    && (f.max_price === undefined || dish.price <= f.max_price)
    && (rules.maxTotal === null || dish.price <= rules.maxTotal)
    && (f.min_spice === undefined || dish.spice_level >= f.min_spice)
    && (f.max_spice === undefined || dish.spice_level <= f.max_spice)
    && (f.min_rating === undefined || (r.rating >= f.min_rating && dish.rating >= f.min_rating))
    && (f.max_eta_minutes === undefined || cartEta([dish.prep_minutes], km) <= f.max_eta_minutes);
}

function vocabulary(rows: Catalogue, foodOnly = false): Set<string> {
  const names = new Set(rows.flatMap(({ dish, restaurant }) => foodOnly
    ? [dish.name, restaurant.cuisine] : [dish.name, restaurant.name, restaurant.cuisine]));
  return new Set([...names].flatMap(name => {
    const tokens = words(name);
    return [...tokens, ...queryWords(name).map(word => normaliseWord(`${word}s`)),
      ...tokens.slice(1).map((word, i) => normaliseWord(tokens[i] + word))];
  }));
}

function knownQuery(query: string, known: Set<string>): string {
  const tokens = queryWords(query);
  const kept: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    if (known.has(normaliseWord(tokens[i]))) kept.push(tokens[i]);
    else if (i + 1 < tokens.length && known.has(normaliseWord(tokens[i] + tokens[i + 1]))) {
      kept.push(tokens[i], tokens[++i]);
    }
  }
  return kept.join(' ');
}

export async function searchRestaurants(p: Profile, f: SearchInput): Promise<SearchOut> {
  const parsed = SearchInput.safeParse(f);
  if (!parsed.success) throw new AppError('INVALID_INPUT', 'Invalid search filters.', 'Check the search limits.');
  const catalogue = await readCatalogue(db);
  const cityRows = catalogue.filter(({ restaurant }) => restaurant.city === p.city);
  const query = readQuery(parsed.data, cityRows);
  const namedIds = new Set(query.named.map(restaurant => restaurant.id));
  const rows = namedIds.size ? cityRows.filter(({ restaurant }) => namedIds.has(restaurant.id)) : cityRows;
  f = query.filters;
  const baseRules = mergeRules(NO_RULES, query.jain ? { diet: 'jain' } : {});
  const rules = mergeRules(baseRules, f);
  const exclusions = query.excluded.map(word => ({
    word: normaliseWord(word),
    allergens: Object.hasOwn(allergenAliases, word.toLowerCase()) ? allergenAliases[word.toLowerCase()] : [],
  }));
  const excluded = (dish: DishOut) => exclusions.some(({ word, allergens }) => words(dish.name).includes(word)
    || allergens.some(allergen => dish.allergens.includes(allergen) || (allergen === 'egg' && dish.veg_type === 'egg')));
  const originalQuery = f.query;
  const food = query.named.length ? withoutRestaurant(originalQuery ?? '', query.named[0].name) : originalQuery ?? '';
  let partial = false;
  let reason: string | null = null;
  const find = () => rows.filter(({ dish, restaurant }) => !excluded(dish) && matches(p, rules, f, dish, restaurant, partial))
    .map(({ dish, restaurant }) => ({ dish, restaurant, rank: textRank(dish, restaurant, f.query, partial), eta: dishEta(p, dish, restaurant) }));
  let found = find();
  if (!found.length && originalQuery && f.cuisine && rows.some(({ dish, restaurant }) =>
    textRank(dish, restaurant, originalQuery) >= 2)) {
    const cuisine = f.cuisine;
    const strict = f;
    f = { ...f, cuisine: undefined };
    found = find();
    if (found.length) reason = `Ignored cuisine '${cuisine}' because it hid ${originalQuery}.`;
    else f = strict;
  }
  // Numbers remaining after quantity removal identify a restaurant; don't repair a conflicting id.
  if (!found.length && originalQuery && (namedIds.size || !words(originalQuery).some(word => /^\d+$/.test(word)))) {
    const known = knownQuery(originalQuery, vocabulary(catalogue));
    const knownFood = knownQuery(food, vocabulary(catalogue, true));
    // Dropping an unknown food must not turn "sushi from <restaurant>" into its entire menu.
    if (knownFood) {
      f = { ...f, query: known };
      found = find();
      if (!found.length && new Set(words(knownFood)).size >= 2) {
        partial = true;
        found = find();
      }
      if (found.length && (partial || known !== originalQuery)) {
        reason = partial ? `No exact match for '${originalQuery}'; showing partial matches.`
          : `No exact match for '${originalQuery}'; these dishes match '${knownFood}'.`;
      }
    }
  }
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
    reason, relax_filter: null,
  };
  if (found.length === 0) {
    Object.assign(result, explainEmpty(p, f, baseRules, rows, partial));
    if (query.named.length === 1 && food && !rows.some(({ dish, restaurant }) => textRank(dish, restaurant, f.query, partial) > 0)) {
      result.reason = `${query.named[0].name} doesn't sell ${food}.`;
    }
    if (rows.some(({ dish, restaurant }) => excluded(dish) && matches(p, rules, f, dish, restaurant, partial))) {
      result.reason = `No matching dishes are available in ${p.city} after excluding ${query.excluded.join(', ')}.`;
      result.relax_filter = 'query';
    }
  }
  if (originalQuery && result.reason && !result.reason.includes('after excluding') && !result.reason.startsWith('Ignored cuisine ')) {
    const sold = rows.filter(({ dish, restaurant }) => textRank(dish, restaurant, originalQuery) > 0);
    if (sold.length) {
      const name = originalQuery[0].toUpperCase() + originalQuery.slice(1);
      const safe = sold.filter(({ dish }) => checkDish(p, rules, dish, { is_open: true }).length === 0
        && (!f.veg_only || dish.veg_type === 'veg'));
      if (!safe.length) {
        result.reason = `${name} is sold in ${p.city}, but it doesn't fit the user's diet or allergies. Don't relax those.`;
        result.relax_filter = null;
      } else if (!f.include_closed && safe.every(({ restaurant }) => !restaurant.is_open)) {
        result.reason = `The matching restaurants in ${p.city} are closed.`;
        result.relax_filter = 'include_closed';
      } else {
        const filter = filters.find(key => key !== 'query' && f[key] !== undefined && safe.some(({ dish, restaurant }) => {
          const only = { query: originalQuery, include_closed: true, [key]: f[key] };
          return !matches(p, mergeRules(baseRules, { max_total: key === 'max_total' ? f.max_total : undefined }), only, dish, restaurant);
        }));
        if (filter) {
          result.reason = `${name} is sold in ${p.city}, but ${filter} removes it.`;
          result.relax_filter = filter;
        }
      }
      if (found.length) result.reason += ' These are partial matches.';
    } else if (/^No matching dishes are available|^No .+ is sold in /.test(result.reason)) {
      result.reason = `No ${originalQuery} is sold in ${p.city}. Ask the user whether to try a different dish.`;
      result.relax_filter = 'query';
    }
  }
  return result;
}

export function dishEta(p: Profile, dish: DishOut, r: Restaurant): number {
  return cartEta([dish.prep_minutes], distanceKm(p, r));
}

export async function getMenu(p: Profile, restaurantId: string): Promise<MenuOut> {
  const [r] = await db.select(restaurantFields).from(restaurants).where(eq(restaurants.id, restaurantId));
  if (!r) throw new AppError('NOT_FOUND', 'Restaurant not found.', 'Choose a restaurant from search.');
  const rows = await readCatalogue(db, eq(restaurants.id, restaurantId));
  const hidden = { DIET_BLOCKED: 0, ALLERGEN_BLOCKED: 0 };
  const safe: MenuOut['dishes'] = [];
  for (const { dish } of rows) {
    const violations = checkDish(p, NO_RULES, dish, { is_open: true });
    if (violations.length === 0) safe.push({ ...dish, eta_minutes: dishEta(p, dish, r) });
    for (const code of new Set(violations.map((v) => v.code))) {
      if (code !== 'RESTAURANT_CLOSED') hidden[code]++;
    }
  }
  return { restaurant: restaurantOut(p, r), dishes: safe, hidden_by_reason: hidden };
}
