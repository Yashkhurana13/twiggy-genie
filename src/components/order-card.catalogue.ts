// Presentation-only restaurant labels from the seeded catalogue. Order prices, quantities,
// tracking and safety decisions always come from the order API.
import dishes from '../../data/dishes.json';
import restaurants from '../../data/restaurants.json';

export type OrderCatalogue = {
  dishRestaurants: Record<string, string>;
  restaurants: Record<string, { id: string; name: string }>;
};
export const orderCatalogue: OrderCatalogue = {
  dishRestaurants: Object.fromEntries(dishes.map(dish => [dish.id, dish.restaurant_id])),
  restaurants: Object.fromEntries(restaurants.map(restaurant => [restaurant.id, { id: restaurant.id, name: restaurant.name }])),
};
