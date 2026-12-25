import { BrowseInput, browseRestaurants } from '@/core/browse';
import { AppError } from '@/core/errors';
import { BrowseOut } from '@/core/schemas';
import { optionalUser, route } from '@/lib/http';

export const runtime = 'nodejs';
const numbers = new Set(['min_rating', 'max_eta_minutes']);

export const GET = route(async req => {
  const profile = await optionalUser(req);
  const params = new URL(req.url).searchParams;
  const input: Record<string, unknown> = {};
  for (const key of new Set(params.keys())) {
    if (!Object.hasOwn(BrowseInput.shape, key)) {
      throw new AppError('INVALID_INPUT', 'Unsupported browsing parameter.', 'Use only supported browsing filters.');
    }
    const values = params.getAll(key);
    if (values.length !== 1) throw new AppError('INVALID_INPUT', 'Repeated browsing parameter.', 'Supply each filter once.');
    const value = values[0];
    input[key] = numbers.has(key) ? (value.trim() ? Number(value) : NaN)
      : key === 'veg_only' && ['true', 'false'].includes(value) ? value === 'true' : value;
  }
  return Response.json(BrowseOut.parse(await browseRestaurants(profile, BrowseInput.parse(input))));
});
