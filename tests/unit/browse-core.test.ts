import { afterEach, expect, it, vi } from 'vitest';
import { db } from '@/db/client';
import { browseMenu, browseRestaurants, BrowseInput } from '@/core/browse';
import { BrowseMenuOut, BrowseOut } from '@/core/schemas';
import { profile, restaurant, dish } from '../components/fixtures';

const location = { lat: profile.lat, lng: profile.lng };
const row = { dish: { ...dish, extra_allergens: [] }, restaurant: { ...restaurant, ...location } };
type Row = typeof row;
function catalogue(rows: Row[]) {
  // Replace only database reads; catalogue projections, matching, safety and ETA stay real.
  vi.spyOn(db, 'select').mockImplementation((fields) => {
    const keys = Object.keys(fields ?? {});
    const direct = keys.length === 2 && keys.includes('lat') && keys.includes('lng')
      ? [location] : rows.map(r => r.restaurant);
    return { from: () => ({ where: async () => direct,
      innerJoin: () => ({ where: () => ({ orderBy: async () => rows }) }),
    }) } as unknown as ReturnType<typeof db.select>;
  });
}
afterEach(() => vi.restoreAllMocks());

it('lists more than twenty restaurants, sorting open, rating and id with no query matches', async () => {
  catalogue(Array.from({ length: 27 }, (_, i) => ({
    dish: { ...row.dish, id: `D${i}`, restaurant_id: `R${i.toString().padStart(2, '0')}` },
    restaurant: { ...row.restaurant, id: `R${i.toString().padStart(2, '0')}`, rating: i === 2 ? 5 : 4, is_open: i !== 0 },
  })));
  const result = BrowseOut.parse(await browseRestaurants(null, {}));
  expect(result.restaurants).toHaveLength(27);
  expect(result.restaurants[0].restaurant.id).toBe('R02');
  expect(result.restaurants[1].restaurant.id).toBe('R01');
  expect(result.restaurants.at(-1)?.restaurant.id).toBe('R00');
  expect(result.restaurants.every(r => r.matches.length === 0)).toBe(true);
});

it('uses safe menu dishes for starting prices and ETA, including closed restaurants', async () => {
  catalogue([
    { ...row, dish: { ...row.dish, allergens: ['peanut'], price: 1, prep_minutes: 1 } },
    { ...row, restaurant: { ...row.restaurant, is_open: false } },
  ]);
  const signed = await browseRestaurants(profile, { city: 'Mumbai' });
  expect(signed).toMatchObject({ signed_in: true, city: 'Bengaluru', restaurants: [{ from_price: 343, eta_minutes: 15 }] });
  const guest = await browseRestaurants(null, {});
  expect(guest.restaurants[0]).toMatchObject({ from_price: 1, eta_minutes: 1 });
});

it('drops a restaurant with only unsafe dishes for veg and Jain users', async () => {
  catalogue([{ ...row, dish: { ...row.dish, veg_type: 'nonveg', jain_friendly: false } }]);
  expect((await browseRestaurants(null, {})).restaurants).toHaveLength(1);
  expect((await browseRestaurants(profile, {})).restaurants).toEqual([]);
  expect((await browseRestaurants({ ...profile, diet: 'jain' }, {})).restaurants).toEqual([]);
});

it.each([undefined, 'Mysore Masala Dosa'])('filters restaurant ratings independently of dish ratings with q=%s', async q => {
  catalogue([{ ...row, dish: { ...row.dish, rating: 1 }, restaurant: { ...row.restaurant, rating: 5 } }]);
  const result = await browseRestaurants(profile, { q, min_rating: 5 });
  expect(result.restaurants).toHaveLength(1);
  expect(result.restaurants[0].matches).toHaveLength(q ? 1 : 0);
});

it.each([
  { cuisine: 'Chinese' }, { min_rating: 5 }, { max_eta_minutes: 14 },
])('applies listing filter %j', async filter => {
  catalogue([row]);
  expect((await browseRestaurants(profile, filter)).restaurants).toEqual([]);
});

it('applies the veg-only filter even to an unrestricted guest', async () => {
  catalogue([{ ...row, dish: { ...row.dish, veg_type: 'egg' } }]);
  expect((await browseRestaurants(null, { veg_only: false })).restaurants).toHaveLength(1);
  expect((await browseRestaurants(null, { veg_only: true })).restaurants).toEqual([]);
});

it('preserves search fallback explanations and only publishes three matching dishes', async () => {
  catalogue(Array.from({ length: 5 }, (_, i) => ({ ...row, dish: { ...row.dish, id: `D${i}` } })));
  const result = await browseRestaurants(profile, { q: 'Mysore Masala Dosa sushi' });
  expect(result.reason).toContain('No exact match');
  expect(result.restaurants[0].matches).toHaveLength(3);
  expect(result.restaurants[0].matches[0]).toHaveProperty('eta_minutes', 15);
});

it('reports no results honestly when the restaurant rating filter removes query matches', async () => {
  catalogue([row]);
  const result = await browseRestaurants(profile, { q: dish.name, min_rating: 5 });
  expect(result.restaurants).toEqual([]);
  expect(result.reason).toContain('rating');
});

it('keeps an explicit cuisine filter even when search would offer a cuisine fallback', async () => {
  catalogue([row]);
  const result = await browseRestaurants(profile, { q: dish.name, cuisine: 'Chinese' });
  expect(result.restaurants).toEqual([]);
  expect(result.reason).toContain('cuisine');
});

it('creates a guest menu in the restaurant city while signed-in menus keep the profile rules', async () => {
  catalogue([{ ...row, restaurant: { ...row.restaurant, city: 'Mumbai' } }]);
  const guest = BrowseMenuOut.parse(await browseMenu(null, 'R1'));
  expect(guest).toMatchObject({ signed_in: false, profile_rules: null, restaurant: { city: 'Mumbai', deliverable: true }, hidden_by_reason: { DIET_BLOCKED: 0, ALLERGEN_BLOCKED: 0 } });
  expect(guest.dishes[0]).toHaveProperty('eta_minutes', 15);
  const signed = await browseMenu(profile, 'R1');
  expect(signed.profile_rules).toEqual({ diet: 'veg', allergens: ['peanut'] });
  expect(signed.restaurant.deliverable).toBe(false);
});

it('never writes during browse functions and strips private catalogue fields', async () => {
  catalogue([row]);
  const insert = vi.spyOn(db, 'insert');
  const update = vi.spyOn(db, 'update');
  const remove = vi.spyOn(db, 'delete');
  const result = BrowseOut.parse(await browseRestaurants(null, { q: dish.name }));
  const menu = BrowseMenuOut.parse(await browseMenu(profile, 'R1'));
  for (const value of [result, menu]) {
    const json = JSON.stringify(value);
    for (const key of ['raw_description', 'lat', 'lng', 'userId', 'user_id']) expect(json).not.toContain(`"${key}"`);
  }
  expect(insert).not.toHaveBeenCalled();
  expect(update).not.toHaveBeenCalled();
  expect(remove).not.toHaveBeenCalled();
});

it('rejects unknown input fields at the core boundary', () => {
  expect(BrowseInput.safeParse({ user_id: 'forged' }).success).toBe(false);
});
