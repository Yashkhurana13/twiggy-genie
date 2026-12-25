import { z } from 'zod';
import { ALLERGENS, CITIES, DIETS, ORDER_STATUSES } from './types';

const rupees = z.number().int().nonnegative();
const minutes = z.number().int().nonnegative();
const rating = z.number().min(0).max(5);
const quantity = z.number().int().min(1).max(20);

export const DishOut = z.object({
  id: z.string(), restaurant_id: z.string(), name: z.string(),
  veg_type: z.enum(['veg', 'egg', 'nonveg']), jain_friendly: z.boolean(),
  spice_level: z.number().int().min(0).max(5), allergens: z.array(z.enum(ALLERGENS)),
  price: rupees, prep_minutes: minutes, rating,
});
export type DishOut = z.infer<typeof DishOut>;

export const RestaurantOut = z.object({
  id: z.string(), name: z.string(), city: z.enum(CITIES), cuisine: z.string(), summary: z.string(),
  rating, open_hours: z.string(), is_open: z.boolean(), price_band: z.number().int().min(1).max(4),
  deliverable: z.boolean(),
});
export type RestaurantOut = z.infer<typeof RestaurantOut>;

export const CartOut = z.object({
  restaurant: RestaurantOut.nullable(),
  items: z.array(z.object({ dish: DishOut, quantity, line_total: rupees })),
  total: rupees, eta_minutes: minutes,
  rules: z.object({ diets: z.array(z.enum(DIETS)), allergens: z.array(z.enum(ALLERGENS)), max_total: rupees.nullable() }),
  warnings: z.array(z.string()),
});
export type CartOut = z.infer<typeof CartOut>;

export const PreviewOut = CartOut.extend({
  address: z.string(), confirmation_id: z.string(), expires_at: z.iso.datetime(),
  needs_acknowledgement: z.boolean(), reasons: z.array(z.enum(['ABOVE_2000', 'ABOVE_BUDGET'])),
});
export type PreviewOut = z.infer<typeof PreviewOut>;

export const OrderOut = z.object({
  restaurant: z.object({ id: z.string(), name: z.string() }),
  id: z.string(), status: z.enum(ORDER_STATUSES),
  items: z.array(z.object({ dish_id: z.string(), name: z.string(), unit_price: rupees, quantity, line_total: rupees })),
  total: rupees, address: z.string(), eta_minutes: minutes, placed_at: z.iso.datetime(),
  timeline: z.array(z.object({ status: z.enum(ORDER_STATUSES), at: z.iso.datetime() })), can_cancel: z.boolean(),
});
export type OrderOut = z.infer<typeof OrderOut>;

export const BrowseOut = z.object({
  signed_in: z.boolean(), city: z.enum(CITIES),
  restaurants: z.array(z.object({
    restaurant: RestaurantOut, eta_minutes: minutes, from_price: rupees,
    matches: z.array(DishOut.extend({ eta_minutes: minutes })).max(3),
  })),
  reason: z.string().nullable(),
});
export type BrowseOut = z.infer<typeof BrowseOut>;

export const BrowseMenuOut = z.object({
  signed_in: z.boolean(),
  profile_rules: z.object({ diet: z.enum(DIETS), allergens: z.array(z.enum(ALLERGENS)) }).nullable(),
  restaurant: RestaurantOut,
  dishes: z.array(DishOut.extend({ eta_minutes: minutes })),
  hidden_by_reason: z.object({ DIET_BLOCKED: minutes, ALLERGEN_BLOCKED: minutes }),
});
export type BrowseMenuOut = z.infer<typeof BrowseMenuOut>;
