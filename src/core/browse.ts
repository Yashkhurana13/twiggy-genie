import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/db/client';
import { restaurants } from '@/db/schema';
import { dishEta, getMenu, hasWords, matches, readCatalogue, restaurantOut, searchRestaurants } from './catalogue';
import { AppError } from './errors';
import type { BrowseMenuOut, BrowseOut } from './schemas';
import { CITIES, NO_RULES, type City, type Profile } from './types';

export const BrowseInput = z.strictObject({
  city: z.enum(CITIES).optional(), q: z.string().trim().max(100).optional(),
  cuisine: z.string().trim().max(100).optional(), veg_only: z.boolean().optional(),
  min_rating: z.number().min(0).max(5).optional(),
  max_eta_minutes: z.number().int().nonnegative().optional(),
});
export type BrowseInput = z.infer<typeof BrowseInput>;

async function guestProfile(city: City): Promise<Profile> {
  const [centre] = await db.select({
    lat: sql<number | null>`avg(${restaurants.lat})::float8`, lng: sql<number | null>`avg(${restaurants.lng})::float8`,
  }).from(restaurants).where(eq(restaurants.city, city));
  if (centre.lat === null || centre.lng === null) {
    throw new AppError('INVALID_INPUT', 'City location is unavailable.', 'Choose a city with restaurants.');
  }
  return { userId: '', name: '', city, lat: centre.lat, lng: centre.lng,
    diet: 'nonveg', allergens: [], defaultBudget: null, addressText: '' };
}

export async function browseRestaurants(profile: Profile | null, input: BrowseInput): Promise<BrowseOut> {
  const f = BrowseInput.parse(input);
  const p = profile ?? await guestProfile(f.city ?? 'Bengaluru');
  const base = { signed_in: profile !== null, city: p.city };
  if (f.q) {
    // Restaurant ratings are applied separately: search also filters dish ratings.
    const result = await searchRestaurants(p, { query: f.q, cuisine: f.cuisine,
      veg_only: f.veg_only, max_eta_minutes: f.max_eta_minutes, limit: 20 });
    const found = result.restaurants.filter(({ restaurant }) =>
      (f.min_rating === undefined || restaurant.rating >= f.min_rating)
      && (!f.cuisine || hasWords(restaurant.cuisine, f.cuisine)));
    return { ...base, restaurants: found.map(({ restaurant, dishes }) => ({
      restaurant, eta_minutes: Math.min(...dishes.map(d => d.eta_minutes)),
      from_price: Math.min(...dishes.map(d => d.price)), matches: dishes,
    })), reason: found.length || !result.restaurants.length ? result.reason
      : `No matching restaurants in ${p.city} satisfy the cuisine and restaurant rating filters.` };
  }
  const rows = await readCatalogue(db, eq(restaurants.city, p.city));
  const groups = new Map<string, BrowseOut['restaurants'][number]>();
  for (const { dish, restaurant } of rows) {
    if ((f.min_rating !== undefined && restaurant.rating < f.min_rating)
      || !matches(p, NO_RULES, { cuisine: f.cuisine, veg_only: f.veg_only,
        max_eta_minutes: f.max_eta_minutes, include_closed: true }, dish, restaurant)) continue;
    const eta = dishEta(p, dish, restaurant);
    const group = groups.get(restaurant.id);
    if (group) {
      group.from_price = Math.min(group.from_price, dish.price);
      group.eta_minutes = Math.min(group.eta_minutes, eta);
    } else {
      groups.set(restaurant.id, { restaurant: restaurantOut(p, restaurant),
        from_price: dish.price, eta_minutes: eta, matches: [] });
    }
  }
  const found = [...groups.values()].sort((a, b) => Number(b.restaurant.is_open) - Number(a.restaurant.is_open)
    || b.restaurant.rating - a.restaurant.rating || a.restaurant.id.localeCompare(b.restaurant.id));
  return { ...base, restaurants: found, reason: null };
}

export async function browseMenu(profile: Profile | null, restaurantId: string): Promise<BrowseMenuOut> {
  let p = profile;
  if (!p) {
    const [r] = await db.select({ city: restaurants.city }).from(restaurants).where(eq(restaurants.id, restaurantId));
    if (!r) throw new AppError('NOT_FOUND', 'Restaurant not found.', 'Choose a restaurant from browsing.');
    p = await guestProfile(r.city);
  }
  return { ...await getMenu(p, restaurantId), signed_in: profile !== null,
    profile_rules: profile ? { diet: profile.diet, allergens: profile.allergens } : null };
}
