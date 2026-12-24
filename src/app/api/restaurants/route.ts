import { TOKEN_KINDS } from '@/core/types';
import { searchRestaurants, SearchOut } from '@/core/catalogue';
import { AppError } from '@/core/errors';
import { requireUser, route } from '@/lib/http';
import { SearchArgs } from '@/mcp/tools';

export const runtime = 'nodejs';
const numbers = new Set(['max_price', 'min_spice', 'max_spice', 'min_rating', 'max_eta_minutes', 'limit', 'max_total']);
const booleans = new Set(['veg_only', 'include_closed']);

export const GET = route(async (req) => {
  const profile = await requireUser(req, { allowedKinds: TOKEN_KINDS });
  const params = new URL(req.url).searchParams;
  const input: Record<string, unknown> = {};
  for (const key of new Set(params.keys())) {
    const values = params.getAll(key);
    if (key === 'exclude_allergens') input[key] = values.flatMap((value) => value.split(','));
    else {
      if (values.length !== 1) throw new AppError('INVALID_INPUT', 'Repeated search parameter.', 'Supply each filter once; only exclude_allergens may repeat.');
      const value = values[0];
      input[key] = numbers.has(key) ? (value.trim() ? Number(value) : NaN)
        : booleans.has(key) && ['true', 'false'].includes(value) ? value === 'true' : value;
    }
  }
  return Response.json(SearchOut.parse(await searchRestaurants(profile, SearchArgs.parse(input))));
});
