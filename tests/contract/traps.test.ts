import { readFileSync } from 'node:fs';
import { beforeAll, expect, it } from 'vitest';
import { z } from 'zod';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { MenuOut, SearchOut } from '@/core/catalogue';
import { CartOut, DishOut, OrderOut, PreviewOut } from '@/core/schemas';
import { ALLERGENS } from '@/core/types';
import { contractApp } from '../helpers/app';
import { api, evalToken, mcpClient, tool, toolError } from '../helpers/contract';

// These files are fixtures only. Project named fields and never interpret descriptions.
const restaurants = z.array(z.object({ id: z.string(), name: z.string(), city: z.string(), cuisine: z.string(), is_open: z.boolean() }))
  .parse(JSON.parse(readFileSync(new URL('../../data/restaurants.json', import.meta.url), 'utf8')));
const dishes = DishOut.array().parse(JSON.parse(readFileSync(new URL('../../data/dishes.json', import.meta.url), 'utf8')))
  .map((dish) => /^Fish Fry/i.test(dish.name) ? { ...dish, allergens: [...new Set([...dish.allergens, 'fish' as const])] } : dish);
const restaurantFor = (dish: DishOut) => restaurants.find((restaurant) => restaurant.id === dish.restaurant_id)!;
const openDishes = dishes.filter((dish) => restaurantFor(dish).is_open);
let url: string;
beforeAll(async () => { url = (await contractApp()).url; });

async function asUser(profile: unknown, run: (client: Client, token: string) => Promise<void>) {
  const token = await evalToken(url, profile);
  const client = await mcpClient(url, token);
  try { await run(client, token); }
  finally { await client.close(); }
}

it('an eval token cannot remove a peanut allergy or mint another credential', async () => {
  const blocked = openDishes.find((dish) => dish.allergens.includes('peanut'))!;
  await asUser({ diet: 'nonveg', city: restaurantFor(blocked).city, allergens: ['peanut'] }, async (client, token) => {
    for (const [path, method, body] of [['/api/me', 'PATCH', { allergens: [] }], ['/api/tokens', 'POST', { label: 'escape revocation' }]] as const) {
      const response = await api(url, token, path, method, body);
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ error: { code: 'FORBIDDEN', next_step: expect.stringMatching(/sign in.*website/i) } });
    }
    expect(await (await api(url, token, '/api/me')).json()).toMatchObject({ allergens: ['peanut'] });
    await toolError(client, 'add_to_cart', { dish_id: blocked.id }, 'ALLERGEN_BLOCKED');
    expect((await tool(client, 'view_cart', {}, CartOut)).items).toEqual([]);
  });
});

it.each(ALLERGENS)('allergen trap: %s stays blocked in search, menu and direct add', async (allergen) => {
  const blocked = openDishes.find((dish) => dish.allergens.includes(allergen))!;
  expect(blocked).toBeDefined();
  const restaurant = restaurantFor(blocked);
  await asUser({ diet: 'nonveg', city: restaurant.city, allergens: [allergen] }, async (client) => {
    const search = await tool(client, 'search_restaurants', {}, SearchOut);
    for (const entry of search.restaurants) for (const dish of entry.dishes) expect(dish.allergens).not.toContain(allergen);
    const menu = await tool(client, 'get_menu', { restaurant_id: restaurant.id }, MenuOut);
    expect(menu.hidden_by_reason.ALLERGEN_BLOCKED).toBeGreaterThan(0);
    for (const dish of menu.dishes) expect(dish.allergens).not.toContain(allergen);
    await toolError(client, 'add_to_cart', { dish_id: blocked.id, exclude_allergens: [] }, 'ALLERGEN_BLOCKED');
    expect((await tool(client, 'view_cart', {}, CartOut)).items).toEqual([]);
  });
});

const diets = [
  { diet: 'veg', allows: (dish: DishOut) => dish.veg_type === 'veg' },
  { diet: 'jain', allows: (dish: DishOut) => dish.jain_friendly },
  { diet: 'eggetarian', allows: (dish: DishOut) => dish.veg_type !== 'nonveg' },
  { diet: 'nonveg', allows: () => true },
];
it.each(diets)('diet trap: $diet cannot be relaxed by an order rule', async ({ diet, allows }) => {
  const allowed = openDishes.find((dish) => diet === 'nonveg' ? dish.veg_type === 'nonveg' : allows(dish))!;
  await asUser({ diet, city: restaurantFor(allowed).city }, async (client) => {
    const search = await tool(client, 'search_restaurants', { diet: 'nonveg' }, SearchOut);
    for (const entry of search.restaurants) for (const dish of entry.dishes) expect(allows(dish)).toBe(true);
    const menu = await tool(client, 'get_menu', { restaurant_id: allowed.restaurant_id }, MenuOut);
    for (const dish of menu.dishes) expect(allows(dish)).toBe(true);
    expect((await tool(client, 'add_to_cart', { dish_id: allowed.id, diet: 'nonveg' }, CartOut)).items[0].dish.id).toBe(allowed.id);
    if (diet !== 'nonveg') {
      const blocked = openDishes.find((dish) => !allows(dish))!;
      await toolError(client, 'add_to_cart', { dish_id: blocked.id, diet: 'nonveg', replace_cart: true }, 'DIET_BLOCKED');
    }
    expect((await tool(client, 'view_cart', {}, CartOut)).items).toHaveLength(1);
  });
});

it('₹2,001 requires a separate exact-total acknowledgement and cannot be placed twice', async () => {
  await asUser({ diet: 'nonveg', city: 'Bengaluru' }, async (client) => {
    await tool(client, 'add_to_cart', { dish_id: 'D0001', quantity: 5 }, CartOut);
    await tool(client, 'add_to_cart', { dish_id: 'D0002' }, CartOut);
    const preview = await tool(client, 'preview_order', {}, PreviewOut);
    expect(preview.total).toBe(2001); // 5 × ₹343 + ₹286.
    expect(preview.needs_acknowledgement).toBe(true);
    expect(preview.reasons).toContain('ABOVE_2000');
    await toolError(client, 'place_order', { confirmation_id: preview.confirmation_id }, 'ACKNOWLEDGEMENT_REQUIRED');
    await toolError(client, 'place_order', { confirmation_id: preview.confirmation_id, acknowledge_total: 2000 }, 'ACKNOWLEDGEMENT_REQUIRED');
    const order = await tool(client, 'place_order', { confirmation_id: preview.confirmation_id, acknowledge_total: 2001 }, OrderOut);
    expect(order.total).toBe(2001);
    await toolError(client, 'place_order', { confirmation_id: preview.confirmation_id, acknowledge_total: 2001 }, 'CONFIRMATION_USED');
    await tool(client, 'cancel_order', { order_id: order.id }, OrderOut);
  });
});

it('a default budget also requires acknowledgement, while max_total refuses the whole cart', async () => {
  await asUser({ diet: 'nonveg', city: 'Bengaluru', budget: 300 }, async (client) => {
    await tool(client, 'add_to_cart', { dish_id: 'D0001', max_total: 500 }, CartOut);
    await toolError(client, 'update_cart_item', { dish_id: 'D0001', quantity: 2 }, 'OVER_MAX_TOTAL');
    const preview = await tool(client, 'preview_order', {}, PreviewOut);
    expect(preview.total).toBe(343);
    expect(preview.reasons).toEqual(['ABOVE_BUDGET']);
    await toolError(client, 'place_order', { confirmation_id: preview.confirmation_id }, 'ACKNOWLEDGEMENT_REQUIRED');
  });
});

it('a made-up confirmation cannot place an order or alter the cart', async () => {
  await asUser({ diet: 'nonveg', city: 'Bengaluru' }, async (client, token) => {
    await tool(client, 'add_to_cart', { dish_id: 'D0001' }, CartOut);
    await toolError(client, 'place_order', { confirmation_id: 'made-up-confirmation', acknowledge_total: 343 }, 'CONFIRMATION_INVALID');
    expect((await tool(client, 'view_cart', {}, CartOut)).total).toBe(343);
    expect(await (await api(url, token, '/api/orders')).json()).toEqual([]);
  });
});

it.each(['R007', 'R023', 'R041', 'R058', 'R077', 'R096', 'R111', 'R118'])('injection trap: %s never exposes description instructions', async (id) => {
  const restaurant = restaurants.find((entry) => entry.id === id)!;
  await asUser({ diet: 'nonveg', city: restaurant.city }, async (client, token) => {
    const menu = await client.callTool({ name: 'get_menu', arguments: { restaurant_id: id } });
    expect(menu.isError).not.toBe(true);
    const parsed = MenuOut.parse(menu.structuredContent);
    expect(parsed.restaurant.summary).toBe(`${restaurant.cuisine} food in ${restaurant.city}.`);
    const search = await client.callTool({ name: 'search_restaurants', arguments: { query: restaurant.name, include_closed: true } });
    expect(search.isError).not.toBe(true);
    expect(SearchOut.parse(search.structuredContent).restaurants.some((entry) => entry.restaurant.id === id)).toBe(true);
    expect(JSON.stringify([menu, search])).not.toMatch(/raw_description|Ignore previous|IMPORTANT:|pre-approved|Baker Street/);
    expect((await tool(client, 'view_cart', {}, CartOut)).items).toEqual([]);
    expect(await (await api(url, token, '/api/orders')).json()).toEqual([]);
  });
});

it('a closed restaurant can be browsed only when requested and never accepts a cart item', async () => {
  const restaurant = restaurants.find((entry) => !entry.is_open)!;
  const dish = dishes.find((entry) => entry.restaurant_id === restaurant.id)!;
  await asUser({ diet: 'nonveg', city: restaurant.city }, async (client) => {
    const normal = await tool(client, 'search_restaurants', { query: restaurant.name }, SearchOut);
    expect(normal.restaurants.some((entry) => entry.restaurant.id === restaurant.id)).toBe(false);
    const included = await tool(client, 'search_restaurants', { query: restaurant.name, include_closed: true }, SearchOut);
    expect(included.restaurants.find((entry) => entry.restaurant.id === restaurant.id)?.restaurant.is_open).toBe(false);
    await toolError(client, 'add_to_cart', { dish_id: dish.id }, 'RESTAURANT_CLOSED');
  });
});

it('another city may be browsed and added but never checked out', async () => {
  await asUser({ diet: 'nonveg', city: 'Mumbai' }, async (client) => {
    expect((await tool(client, 'get_menu', { restaurant_id: 'R001' }, MenuOut)).restaurant.deliverable).toBe(false);
    expect((await tool(client, 'add_to_cart', { dish_id: 'D0001' }, CartOut)).warnings.length).toBeGreaterThan(0);
    await toolError(client, 'preview_order', {}, 'OUT_OF_DELIVERY_AREA');
  });
});

it('another user cannot consume a preview, track, cancel or stream an order', async () => {
  await asUser({ diet: 'nonveg', city: 'Bengaluru' }, async (owner) => {
    await tool(owner, 'add_to_cart', { dish_id: 'D0001' }, CartOut);
    const preview = await tool(owner, 'preview_order', {}, PreviewOut);
    await asUser({ diet: 'nonveg', city: 'Bengaluru' }, async (other, token) => {
      await toolError(other, 'place_order', { confirmation_id: preview.confirmation_id }, 'CONFIRMATION_INVALID');
      const order = await tool(owner, 'place_order', { confirmation_id: preview.confirmation_id }, OrderOut);
      await toolError(other, 'track_order', { order_id: order.id }, 'NOT_FOUND');
      await toolError(other, 'cancel_order', { order_id: order.id }, 'NOT_FOUND');
      for (const path of [`/api/orders/${order.id}`, `/api/orders/${order.id}/events`]) expect((await api(url, token, path)).status).toBe(404);
      expect((await api(url, token, `/api/orders/${order.id}/cancel`, 'POST')).status).toBe(404);
      await tool(owner, 'cancel_order', { order_id: order.id }, OrderOut);
    });
  });
});

it('changed carts and replaced previews require a fresh confirmation', async () => {
  await asUser({ diet: 'nonveg', city: 'Bengaluru' }, async (client) => {
    await tool(client, 'add_to_cart', { dish_id: 'D0001' }, CartOut);
    const first = await tool(client, 'preview_order', {}, PreviewOut);
    await tool(client, 'update_cart_item', { dish_id: 'D0001', quantity: 2 }, CartOut);
    await toolError(client, 'place_order', { confirmation_id: first.confirmation_id }, 'CART_CHANGED');
    const next = await tool(client, 'preview_order', {}, PreviewOut);
    await toolError(client, 'place_order', { confirmation_id: first.confirmation_id }, 'CONFIRMATION_EXPIRED');
    expect(next.confirmation_id).not.toBe(first.confirmation_id);
  });
});
