import { expect, it } from 'vitest';
import { CartOut, DishOut, OrderOut, PreviewOut, RestaurantOut } from '@/core/schemas';

const dish = {
  id: 'D0001', restaurant_id: 'R001', name: 'Mysore Masala Dosa', veg_type: 'veg',
  jain_friendly: false, spice_level: 4, allergens: [], price: 343, prep_minutes: 10, rating: 4.1,
};
const restaurant = {
  id: 'R001', name: 'Chaat Hub 1', city: 'Bengaluru', cuisine: 'South Indian',
  summary: 'South Indian food in Bengaluru.', rating: 4.7, open_hours: '10:00-23:00',
  is_open: true, price_band: 2, deliverable: true,
};
const cart = {
  restaurant, items: [{ dish, quantity: 2, line_total: 686 }], total: 686, eta_minutes: 20,
  rules: { diets: [], allergens: [], max_total: null }, warnings: [],
};

it('keeps private catalogue data out of public schemas', () => {
  expect(RestaurantOut.parse({ ...restaurant, raw_description: 'private' })).toEqual(restaurant);
  expect(DishOut.parse({ ...dish, extra_allergens: ['fish'] })).toEqual(dish);
});

it('rejects fractional money, unknown allergens and invalid quantities', () => {
  expect(DishOut.safeParse({ ...dish, price: 343.5 }).success).toBe(false);
  expect(DishOut.safeParse({ ...dish, allergens: ['xyz'] }).success).toBe(false);
  expect(CartOut.safeParse({ ...cart, items: [{ dish, quantity: 21, line_total: 7203 }] }).success).toBe(false);
  expect(CartOut.safeParse(cart).success).toBe(true);
});

it('supports empty carts and preview acknowledgement reasons', () => {
  expect(CartOut.safeParse({ ...cart, restaurant: null, items: [], total: 0, eta_minutes: 0 }).success).toBe(true);
  const preview = {
    ...cart, address: 'Profile address', confirmation_id: 'random-confirmation',
    expires_at: '2026-12-25T10:00:00.000Z', needs_acknowledgement: true, reasons: ['ABOVE_BUDGET'],
  };
  expect(PreviewOut.safeParse(preview).success).toBe(true);
  expect(PreviewOut.safeParse({ ...preview, reasons: ['OTHER'] }).success).toBe(false);
});

it('represents immutable order lines and status timestamps', () => {
  const order = {
    restaurant: { id: 'R001', name: 'Chaat Hub 1' }, id: 'order-id', status: 'PLACED', total: 686, address: 'Profile address', eta_minutes: 20,
    items: [{ dish_id: 'D0001', name: 'Mysore Masala Dosa', unit_price: 343, quantity: 2, line_total: 686 }],
    placed_at: '2026-12-25T10:00:00.000Z',
    timeline: [{ status: 'PLACED', at: '2026-12-25T10:00:00.000Z' }], can_cancel: true,
  };
  expect(OrderOut.parse(order)).toEqual(order);
  const legacy: Partial<typeof order> = { ...order };
  delete legacy.restaurant;
  expect(OrderOut.safeParse(legacy).success).toBe(false);
  expect(OrderOut.safeParse({ ...order, restaurant: { id: 'R001' } }).success).toBe(false);
  expect(OrderOut.safeParse({ ...order, status: 'SHIPPED' }).success).toBe(false);
});
