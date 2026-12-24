import { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { searchRestaurants, getMenu } from '@/core/catalogue';
import { addToCart, updateCartItem, viewCart } from '@/core/cart';
import { previewOrder, placeOrder } from '@/core/checkout';
import { trackOrder, cancelOrder } from '@/core/orders';
import { AppError } from '@/core/errors';
import type { CartOut, OrderOut } from '@/core/schemas';
import type { Profile } from '@/core/types';
import { tools } from './tools';

function cartText(cart: CartOut): string {
  return [
    cart.restaurant ? `${cart.restaurant.name} (${cart.restaurant.id})` : 'Empty cart.',
    ...cart.items.map(({ dish, quantity, line_total }) => `${quantity} × ${dish.name} (${dish.id}): ₹${line_total}`),
    `Total ₹${cart.total}; ETA ${cart.eta_minutes} minutes.`, ...cart.warnings,
  ].join('\n');
}

function orderText(order: OrderOut): string {
  return [`Order ${order.id}: ${order.status}. Total ₹${order.total}; ETA ${order.eta_minutes} minutes.`,
    ...order.items.map((item) => `${item.quantity} × ${item.name} (${item.dish_id}): ₹${item.line_total}`),
    `Address: ${order.address}. ${order.can_cancel ? 'Cancellation is available if requested.' : 'Cancellation is unavailable.'}`,
  ].join('\n');
}

export function createServer(profile: Profile): McpServer {
  const server = new McpServer({ name: 'twiggy-genie', version: '1.0.0' });

  function register<I, O extends Record<string, unknown>>(
    name: string,
    definition: { description: string; inputSchema: z.ZodType<I>; outputSchema: z.ZodType<O> },
    run: (input: I) => Promise<unknown>,
    summarise: (output: O) => string,
  ) {
    server.registerTool(name, definition, async (input) => {
      try {
        const output = definition.outputSchema.parse(await run(input));
        return { structuredContent: output, content: [{ type: 'text', text: summarise(output) }] };
      } catch (error) {
        const failure = error instanceof AppError
          ? { code: error.code, message: error.message, next_step: error.nextStep }
          : { code: 'INTERNAL_ERROR', message: 'Request could not be completed.', next_step: 'Try again shortly.' };
        if (!(error instanceof AppError)) console.error('MCP tool failed.');
        // Some clients validate structuredContent against the success schema even on errors.
        return { isError: true, content: [{ type: 'text', text: JSON.stringify(failure) }] };
      }
    });
  }

  register('search_restaurants', tools.search_restaurants, (args) => searchRestaurants(profile, args), (output) =>
    output.restaurants.length ? output.restaurants.map(({ restaurant, dishes }) => [
      `${restaurant.name} (${restaurant.id})`,
      ...dishes.map((dish) => `${dish.name} (${dish.id}): ₹${dish.price}; ETA ${dish.eta_minutes} minutes.`),
    ].join('\n')).join('\n') : output.reason ?? 'No matching dishes.');
  register('get_menu', tools.get_menu, ({ restaurant_id }) => getMenu(profile, restaurant_id), (output) => [
    `${output.restaurant.name} (${output.restaurant.id})${output.restaurant.is_open ? '' : ' — closed'}`,
    ...output.dishes.map((dish) => `${dish.name} (${dish.id}): ₹${dish.price}`),
    `Hidden: ${output.hidden_by_reason.DIET_BLOCKED} for diet, ${output.hidden_by_reason.ALLERGEN_BLOCKED} for allergens.`,
  ].join('\n'));
  register('add_to_cart', tools.add_to_cart, (args) => addToCart(profile, args), cartText);
  register('update_cart_item', tools.update_cart_item, (args) => updateCartItem(profile, args), cartText);
  register('view_cart', tools.view_cart, () => viewCart(profile), cartText);
  register('preview_order', tools.preview_order, (args) => previewOrder(profile, args), (output) => [
    cartText(output), `Address: ${output.address}.`,
    `confirmation_id: ${output.confirmation_id}; expires_at: ${output.expires_at}.`,
    'Show these items and total and get a clear yes before place_order.',
    ...(output.needs_acknowledgement ? [`Ask again about the exact total (${output.reasons.join(', ')}); after agreement pass acknowledge_total: ${output.total}.`] : []),
  ].join('\n'));
  register('place_order', tools.place_order, (args) => placeOrder(profile, args), orderText);
  register('track_order', tools.track_order, ({ order_id }) => trackOrder(profile, order_id), orderText);
  register('cancel_order', tools.cancel_order, ({ order_id }) => cancelOrder(profile, order_id), orderText);
  return server;
}
