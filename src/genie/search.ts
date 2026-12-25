import { SearchOut } from '@/core/catalogue';
import type { SavedDish } from './conversation';
import { matchesRequestedFood, requestedFood } from './search-evidence';
import { normalName } from './food-names';

/** Alternatives share the original filters and tool step, but never become exact matches. */
export async function searchWithAlternatives(
  call: (args: Record<string, unknown>) => Promise<unknown>, args: Record<string, unknown>, safe: (row: SavedDish) => boolean,
  request?: ReturnType<typeof requestedFood>,
) {
  const rows = (result: SearchOut): SavedDish[] => result.restaurants.flatMap(({ restaurant, dishes }) =>
    dishes.map(dish => ({ dish, restaurant, eta_minutes: dish.eta_minutes }))).filter(safe);
  let result = SearchOut.parse(await call(args));
  let dishes = rows(result);
  let requestFeedback = request ? { reason: result.reason, relax_filter: result.relax_filter } : undefined;
  if (request && !dishes.some(row => matchesRequestedFood(row, request))
    && !(request.cuisine && !args.query && normalName(String(args.cuisine ?? '')) === normalName(request.cuisine))
    && normalName(String(args.query ?? '')) !== normalName(request.query)) {
    const checked = SearchOut.parse(await call({ ...args, query: request.query }));
    const requested = rows(checked).filter(row => matchesRequestedFood(row, request));
    dishes = [...new Map([...requested, ...dishes].map(row => [row.dish.id, row])).values()];
    result = checked;
    requestFeedback = { reason: checked.reason, relax_filter: checked.relax_filter };
  }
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
  return { result, dishes, alternatives, requestFeedback };
}
