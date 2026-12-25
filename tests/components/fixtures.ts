import type { CartOut, DishOut, OrderOut, RestaurantOut } from '@/core/schemas';
import type { Profile } from '@/core/types';
import type { accessTokens } from '@/db/schema';

type TokenRow = typeof accessTokens.$inferSelect;
export const token = {
  id: '8ca3ac9c-e8bb-4d60-a005-cf9d3b8131be', label: 'Laptop',
  expires_at: '2027-01-01T00:00:00Z', revoked_at: null,
} satisfies Pick<TokenRow, 'id' | 'label'> & { expires_at: string; revoked_at: string | null };
export const profile: Profile = { userId: 'd2d65c79-a558-4e08-a97b-3baf87fd50ab', name: 'Asha', diet: 'veg', allergens: ['peanut'], defaultBudget: 500, city: 'Bengaluru', lat: 12, lng: 77, addressText: 'MG Road' };
export const dish: DishOut = { id: 'D0001', restaurant_id: 'R1', name: 'Mysore Masala Dosa', veg_type: 'veg', jain_friendly: false, spice_level: 3, allergens: ['gluten'], price: 343, prep_minutes: 15, rating: 4.5 };
export const restaurant: RestaurantOut = { id: 'R1', name: 'Dosa stall', city: 'Bengaluru', cuisine: 'South Indian', summary: 'South Indian in Bengaluru', rating: 4.5, open_hours: '9–9', is_open: true, price_band: 2, deliverable: true };
export const cart: CartOut = { restaurant, items: [{ dish, quantity: 1, line_total: 343 }], total: 343, eta_minutes: 25, rules: { diets: ['veg'], allergens: ['peanut'], max_total: null }, warnings: [] };
export const order: OrderOut = { restaurant: { id: 'R001', name: 'Chaat Hub 1' }, id: 'O1', status: 'PLACED', items: [{ dish_id: dish.id, name: dish.name, unit_price: 343, quantity: 1, line_total: 343 }], total: 343, address: 'MG Road', eta_minutes: 25, placed_at: '2026-12-25T12:00:00Z', timeline: [{ status: 'PLACED', at: '2026-12-25T12:00:00Z' }], can_cancel: true };
