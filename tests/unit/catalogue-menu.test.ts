import { afterEach, expect, it, vi } from 'vitest';
import { getMenu, searchRestaurants, MenuOut } from '@/core/catalogue';
import { db } from '@/db/client';
import { dish, restaurant, profile } from '../components/fixtures';

afterEach(() => vi.restoreAllMocks());
it('uses the same per-dish delivery estimate for search and menus without losing menu fields', async () => {
  const row = { ...restaurant, lat: profile.lat, lng: profile.lng };
  const catalogue = [{ dish: { ...dish, extra_allergens: [] }, restaurant: row }];
  const select = vi.spyOn(db, 'select');
  const menuQuery = { from: () => ({ where: async () => [row] }) };
  const catalogueQuery = { from: () => ({ innerJoin: () => ({ where: () => ({ orderBy: async () => catalogue }) }) }) };
  select.mockReturnValueOnce(menuQuery as unknown as ReturnType<typeof db.select>);
  select.mockReturnValue(catalogueQuery as unknown as ReturnType<typeof db.select>);
  const menu = await getMenu(profile, restaurant.id);
  const search = await searchRestaurants(profile, {});
  expect(menu.dishes[0]).toEqual({ ...dish, eta_minutes: 15 });
  expect(menu.dishes[0]).toEqual(search.restaurants[0].dishes[0]);
  expect(MenuOut.parse(menu).dishes[0]).toHaveProperty('eta_minutes', 15);
  expect(menu.hidden_by_reason).toEqual({ DIET_BLOCKED: 0, ALLERGEN_BLOCKED: 0 });
});
