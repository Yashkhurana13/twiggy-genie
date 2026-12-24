import { z } from 'zod';
import { MenuOut, SearchInput, SearchOut } from '@/core/catalogue';
import { CartOut, OrderOut, PreviewOut } from '@/core/schemas';

function optional<S extends z.ZodType>(schema: S, description: string) {
  return schema.nullable().optional().transform((value) => value ?? undefined).describe(description);
}

const rules = {
  diet: optional(SearchInput.shape.diet, 'Additional diet restriction; never relaxes the profile. Example: "veg".'),
  exclude_allergens: optional(SearchInput.shape.exclude_allergens, 'Additional allergens to avoid, including synonyms. Example: ["peanut", "milk"].'),
  max_total: optional(SearchInput.shape.max_total, 'Maximum whole-cart total in whole rupees; replaces an earlier cap. Example: 500.'),
};

export const SearchArgs = SearchInput.extend({
  query: optional(SearchInput.shape.query, 'Dish, restaurant or cuisine words to search for. Example: "masala dosa".'),
  cuisine: optional(SearchInput.shape.cuisine, 'Cuisine to filter by. Example: "South Indian".'),
  veg_only: optional(SearchInput.shape.veg_only, 'Whether to return only vegetarian dishes. Example: true.'),
  max_price: optional(SearchInput.shape.max_price, 'Maximum price per dish in whole rupees. Example: 300.'),
  min_spice: optional(SearchInput.shape.min_spice, 'Minimum spice level from 0 to 5. Example: 3.'),
  max_spice: optional(SearchInput.shape.max_spice, 'Maximum spice level from 0 to 5. Example: 2.'),
  min_rating: optional(SearchInput.shape.min_rating, 'Minimum dish and restaurant rating from 0 to 5. Example: 4.'),
  max_eta_minutes: optional(SearchInput.shape.max_eta_minutes, 'Maximum estimated delivery time in minutes. Example: 30.'),
  include_closed: optional(SearchInput.shape.include_closed, 'Include closed restaurants for browsing; they cannot accept orders. Example: false.'),
  limit: optional(SearchInput.shape.limit, 'Maximum restaurants to return, from 1 to 8. Example: 5.'),
  ...rules,
});
export const MenuArgs = z.strictObject({ restaurant_id: z.string().min(1).describe('Restaurant id from search. Example: "R001".') });
export const AddArgs = z.strictObject({
  dish_id: z.string().min(1).describe('Dish id from search or a menu. Example: "D0001".'),
  quantity: optional(z.number(), 'Portions to add to the existing quantity, default 1; 1 to 20 per dish. Example: 2.'),
  replace_cart: optional(z.boolean(), 'Replace another restaurant’s cart only with the user’s agreement. Example: true.'),
  ...rules,
});
export const UpdateArgs = z.strictObject({
  dish_id: z.string().min(1).describe('Dish id already in the cart. Example: "D0001".'),
  quantity: z.number().describe('New total portions from 1 to 20, or 0 to remove the dish. Example: 2.'),
  ...rules,
});
export const ViewArgs = z.strictObject({});
export const PreviewArgs = z.strictObject(rules);
export const PlaceArgs = z.strictObject({
  confirmation_id: z.string().min(1).describe('Unexpired confirmation_id returned by preview_order after the user agreed. Example: "w4kQ8p-confirmation".'),
  acknowledge_total: optional(z.number().int().nonnegative(), 'Exact preview total in rupees, only after the user explicitly agrees again when needs_acknowledgement is true. Example: 2001.'),
});
export const TrackArgs = z.strictObject({ order_id: optional(z.string().min(1), 'Order id to track; omit for the latest order. Example: "550e8400-e29b-41d4-a716-446655440000".') });
export const CancelArgs = z.strictObject({ order_id: z.string().min(1).describe('Order id the user has explicitly asked to cancel. Example: "550e8400-e29b-41d4-a716-446655440000".') });

export const tools = {
  search_restaurants: {
    description: 'Find safe dishes and restaurants in the user’s city. Use when the user asks for food options and has agreed to the search and any filters. Next, show matching names, prices and ids, then use get_menu or add_to_cart for their choice. Search does not save order rules.',
    inputSchema: SearchArgs, outputSchema: SearchOut,
  },
  get_menu: {
    description: 'Read a restaurant’s menu with unsafe dishes hidden and counts by reason. Use when the user has agreed to browse that restaurant. Next, show safe dish names, prices and ids and ask for a choice before add_to_cart.',
    inputSchema: MenuArgs, outputSchema: MenuOut,
  },
  add_to_cart: {
    description: 'Add portions of a dish and save additional order rules. Use only after the user has agreed to that dish and quantity; replace_cart requires their agreement to discard another restaurant’s items. Next, show the updated cart and use preview_order when they are ready.',
    inputSchema: AddArgs, outputSchema: CartOut,
  },
  update_cart_item: {
    description: 'Set a cart dish’s quantity, or remove it with quantity 0, and save additional order rules. Use after the user has agreed to the change. Next, show the updated cart and create a new preview_order before placing.',
    inputSchema: UpdateArgs, outputSchema: CartOut,
  },
  view_cart: {
    description: 'Read the user’s cart, total, ETA and saved rules. Use when the user asks to see their cart or agrees to review it. Next, ask about changes or use preview_order when they agree to checkout.',
    inputSchema: ViewArgs, outputSchema: CartOut,
  },
  preview_order: {
    description: 'Validate the cart and create a confirmation_id valid for ten minutes. Use when the user has agreed to review checkout. Next, show the items and total, ETA and address, and get a clear yes before place_order. If needs_acknowledgement is true, explain the reasons and ask the user again to agree to the exact total.',
    inputSchema: PreviewArgs, outputSchema: PreviewOut,
  },
  place_order: {
    description: 'Place the exact order from an unexpired preview. Never call without a clear yes from the user after showing the preview items, total and address. Use confirmation_id from that preview; if needs_acknowledgement is true (above ₹2,000 or the default budget), ask the user again and set acknowledge_total to the exact total they agreed to. Next, show the order id and use track_order. If the cart changes or the preview expires, preview again and get a new yes.',
    inputSchema: PlaceArgs, outputSchema: OrderOut,
  },
  track_order: {
    description: 'Read an order’s current status and timeline, defaulting to the latest order. Use when the user asks for tracking or has agreed to see their order status. Next, show the status, order id and ETA; offer cancel_order only if can_cancel is true and the user agrees.',
    inputSchema: TrackArgs, outputSchema: OrderOut,
  },
  cancel_order: {
    description: 'Cancel a specific order while cancellation is still allowed. Use only when the user has explicitly agreed to cancel that order. Next, show the resulting status and order id; use track_order if cancellation is no longer possible.',
    inputSchema: CancelArgs, outputSchema: OrderOut,
  },
};
