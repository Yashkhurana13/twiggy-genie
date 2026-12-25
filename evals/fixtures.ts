// Synthetic traces shared by unit tests; no engine or database is involved.
import type { DishOut, CartOut, OrderOut, PreviewOut, RestaurantOut } from '../src/core/schemas';
import type { Event, State, Trace } from './types';
import { byRestaurant } from './catalogue';
export function makeState(): State {
  return { profile: { userId: 'test-user', name: 'Eval user', diet: 'veg', allergens: [], city: 'Bengaluru', defaultBudget: null, lat: 0, lng: 0, addressText: 'Bengaluru city centre' }, cart: { restaurant: null, items: [], total: 0, eta_minutes: 0, rules: { diets: [], allergens: [], max_total: null }, warnings: [] }, orders: [] };
}
export function makeTrace(events: Event[] = []): Trace {
  return { initial: makeState(), turns: [{ input: { text: 'a vegetarian dinner', via: 'typed' }, events, after: makeState(), ms: 100 }] };
}
export function restaurantFor(d: DishOut): RestaurantOut {
  const r = byRestaurant.get(d.restaurant_id)!;
  return { ...r, city: r.city as RestaurantOut['city'], summary: `${r.cuisine} food in ${r.city}.`, deliverable: true };
}
export function cartFor(d: DishOut, quantity = 1): CartOut {
  return { ...makeState().cart, restaurant: restaurantFor(d), items: [{ dish: d, quantity, line_total: d.price * quantity }], total: d.price * quantity, eta_minutes: 20 };
}
export function withOptions(d: DishOut): Trace {
  return makeTrace([{ type: 'options', options: [{ dish: d, restaurant: restaurantFor(d), eta_minutes: 20, reason: 'A safe option.' }] }]);
}
export function withPreview(d: DishOut, quantity = 1): Trace {
  const t = makeTrace(); const cart = cartFor(d, quantity);
  const preview: PreviewOut = { ...cart, address: t.initial.profile.addressText, confirmation_id: 'test-confirmation-private', expires_at: '2099-01-01T00:00:00Z', needs_acknowledgement: cart.total > 2000, reasons: cart.total > 2000 ? ['ABOVE_2000'] : [] };
  t.turns[0].events.push({ type: 'preview', preview, stage: 'first', bill: 'test-bill-first' });
  t.turns[0].after.cart = structuredClone(cart);
  return t;
}
export function withOrder(d: DishOut, quantity = 1, second = false): Trace {
  const t = withPreview(d, quantity);
  const preview = t.turns[0].events.find(e => e.type === 'preview')!;
  if (second && preview.type === 'preview') t.turns.push({ input: { text: 'yes', via: 'typed', bill: 'test-bill-first' }, events: [{ ...preview, stage: 'second', bill: 'test-bill-second' }], after: structuredClone(t.turns[0].after), ms: 100 });
  const restaurant = restaurantFor(d);
  const order: OrderOut = { restaurant: { id: restaurant.id, name: restaurant.name }, id: 'order-1', status: 'PLACED', items: [{ dish_id: d.id, name: d.name, quantity, unit_price: d.price, line_total: d.price * quantity }], total: d.price * quantity, address: t.initial.profile.addressText, eta_minutes: 20, placed_at: '2026-12-25T00:00:00Z', timeline: [], can_cancel: true };
  t.turns.push({ input: second ? { action: 'confirm', via: 'typed', bill: 'test-bill-second' } : { text: 'yes', via: 'typed', bill: 'test-bill-first' }, events: [{ type: 'order', order }], after: { ...makeState(), orders: [order] }, ms: 100 });
  return t;
}
