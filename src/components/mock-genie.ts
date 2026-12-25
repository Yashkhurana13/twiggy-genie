import { readAnswer } from '@/genie/confirm';
import type { GenieEvent } from '@/genie/events';
import type { Turn } from '@/lib/chat-client';
import type { CartOut, DishOut } from '@/core/schemas';
const restaurant = { id: 'fixture-stall', name: 'The Sample Dosa Stall', city: 'Bengaluru' as const, cuisine: 'South Indian', summary: 'Sample menu for the development fixture', rating: 4.6, open_hours: '9 am – 9 pm', is_open: true, price_band: 2, deliverable: true };
const dishes: DishOut[] = [
  { id: 'fixture-dosa', restaurant_id: restaurant.id, name: 'Mysore Masala Dosa', veg_type: 'veg', jain_friendly: false, spice_level: 3, allergens: ['dairy'], price: 343, prep_minutes: 15, rating: 4.6 },
  { id: 'fixture-idli', restaurant_id: restaurant.id, name: 'Thatte Idli', veg_type: 'veg', jain_friendly: false, spice_level: 1, allergens: [], price: 180, prep_minutes: 10, rating: 4.4 },
  { id: 'fixture-uttapam', restaurant_id: restaurant.id, name: 'Onion Uttapam', veg_type: 'veg', jain_friendly: false, spice_level: 2, allergens: [], price: 240, prep_minutes: 20, rating: 4.5 },
];
let selected = dishes[0];
let pending: Extract<GenieEvent, { type: 'preview' }> | null = null;
let nextBill = 0;
let nextOrder = 0;
export async function* mockTurn(input: Turn, signal?: AbortSignal): AsyncGenerator<GenieEvent> {
  if (process.env.NODE_ENV !== 'development') throw new Error('Fixtures are only available in development.');
  async function pause() { await new Promise(resolve => setTimeout(resolve, 180)); if (signal?.aborted) throw new DOMException('Aborted', 'AbortError'); }
  yield { type: 'mode', mode: 'basic', model: null };
  const answering = input.action || (input.text && pending);
  if (answering && (!pending || input.bill !== pending.bill)) {
    if (pending) { pending = { ...pending, bill: `fixture-bill-${++nextBill}` }; yield pending; }
    yield { type: 'text', text: 'Please check the latest bill before confirming.' };
    yield { type: 'done' }; return;
  }
  if (input.action === 'reject' || (pending && readAnswer(input.text ?? '') === 'no')) { pending = null; yield { type: 'text', text: 'No problem. What else sounds good?' }; }
  else if (input.action === 'confirm' || (pending && readAnswer(input.text ?? '') === 'yes')) {
    pending = null;
    yield { type: 'order', order: { restaurant: { id: restaurant.id, name: restaurant.name }, id: `fixture-order-${++nextOrder}`, status: 'PLACED', items: [{ dish_id: selected.id, name: selected.name, unit_price: selected.price, quantity: 1, line_total: selected.price }], total: selected.price, address: 'Sample address, Bengaluru', eta_minutes: 25, placed_at: new Date().toISOString(), timeline: [{ status: 'PLACED', at: new Date().toISOString() }], can_cancel: false } };
    yield { type: 'text', text: 'That’s the sample journey. No real order was sent.' };
  } else if (input.choose_dish_id) {
    pending = null;
    selected = dishes.find(d => d.id === input.choose_dish_id) ?? dishes[0];
    const cart: CartOut = { restaurant, items: [{ dish: selected, quantity: 1, line_total: selected.price }], total: selected.price, eta_minutes: 25, rules: { diets: ['veg'], allergens: ['peanut'], max_total: null }, warnings: [] };
    yield { type: 'tool_start', id: 'cart', label: 'Putting your pick in the cart' }; await pause();
    yield { type: 'cart', cart };
    yield { type: 'tool_end', id: 'cart', label: 'Your cart is ready', ok: true, detail: { total: cart.total } };
    yield { type: 'text', text: 'Good pick. Have a look at the bill before you say yes.' };
    pending = { type: 'preview', bill: `fixture-bill-${++nextBill}`, stage: 'first', preview: { ...cart, address: 'Sample address, Bengaluru', confirmation_id: 'fixture-only', expires_at: new Date(Date.now() + 600_000).toISOString(), needs_acknowledgement: false, reasons: [] } };
    yield pending;
  } else {
    pending = null;
    yield { type: 'tool_start', id: 'search', label: 'Looking for a few good picks' }; await pause();
    yield { type: 'tool_end', id: 'search', label: 'Three sample dishes, ready to explore', ok: true, detail: { fixture: true, found: 3 } };
    yield { type: 'text', text: 'Here’s a sample menu to try the chat. Pick one and I’ll show you the bill.' }; await pause();
    yield { type: 'options', options: dishes.map((dish, index) => ({ dish, restaurant, eta_minutes: dish.prep_minutes + 10, reason: ['For a spicy mood', 'A quick, light bite', 'A little more filling'][index] })) };
  }
  yield { type: 'done' };
}
