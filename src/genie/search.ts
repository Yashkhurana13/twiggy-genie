import { SearchOut } from '@/core/catalogue';
import type { SavedDish } from './conversation';

/** Alternatives share the original filters and tool step, but never become exact matches. */
export async function searchWithAlternatives(
  call: (args: Record<string, unknown>) => Promise<unknown>, args: Record<string, unknown>, safe: (row: SavedDish) => boolean,
) {
  const rows = (result: SearchOut): SavedDish[] => result.restaurants.flatMap(({ restaurant, dishes }) =>
    dishes.map(dish => ({ dish, restaurant, eta_minutes: dish.eta_minutes }))).filter(safe);
  const result = SearchOut.parse(await call(args));
  const dishes = rows(result);
  let alternatives: SavedDish[] = [];
  if (!dishes.length && (args.query || args.cuisine)) {
    const words = typeof args.query === 'string' ? args.query.match(/[\p{L}\p{N}]+/gu) ?? [] : [];
    const queries = [...new Set(words.reverse())].filter(word => word !== args.query);
    for (const query of [...queries, undefined]) {
      const filters = { ...args };
      if (query === undefined) { delete filters.query; delete filters.cuisine; }
      else filters.query = query;
      alternatives = rows(SearchOut.parse(await call(filters))).slice(0, 6);
      if (alternatives.length) break;
    }
  }
  return { result, dishes, alternatives };
}
