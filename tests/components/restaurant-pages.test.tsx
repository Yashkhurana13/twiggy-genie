// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useEffect } from 'react';
import RestaurantPage from '@/app/restaurants/[id]/page';
import { StoreProvider, useStore, type Store } from '@/components/store';
import type { BrowseMenuOut, CartOut } from '@/core/schemas';
import { cart, dish, profile, restaurant } from './fixtures';

const navigation = vi.hoisted(() => ({ push: vi.fn(), query: new URLSearchParams(), pathname: '/restaurants/R1' }));
vi.mock('next/navigation', () => ({ useRouter: () => navigation, usePathname: () => navigation.pathname, useSearchParams: () => navigation.query }));
let menu: BrowseMenuOut;
let currentCart: CartOut;
let signedIn: boolean;
let mutationError: string | null;
let missing: boolean;
let store: Store;
let mutations: { url: string; body: Record<string, unknown> }[];
function Probe() { const value = useStore(); useEffect(() => { store = value; }, [value]); return null; }
async function mount() {
  const page = await RestaurantPage({ params: Promise.resolve({ id: 'R1' }) });
  const view = render(<StoreProvider>{page}<Probe /></StoreProvider>);
  await screen.findByRole('heading', { name: missing ? 'Restaurant not found' : restaurant.name });
  return view;
}
const row = () => screen.getAllByRole('article')[0];
const add = () => within(row()).getByRole('button', { name: `Add ${dish.name}` });

beforeEach(() => {
  vi.clearAllMocks(); navigation.query = new URLSearchParams();
  signedIn = true; mutationError = null; missing = false; mutations = [];
  currentCart = { ...cart, restaurant: null, items: [], total: 0 };
  menu = { signed_in: true, profile_rules: { diet: 'veg', allergens: ['peanut'] }, restaurant,
    dishes: [{ ...dish, eta_minutes: 25 }, { ...dish, id: 'D2', price: 200, spice_level: 1, rating: 4.2, eta_minutes: 20 }],
    hidden_by_reason: { DIET_BLOCKED: 2, ALLERGEN_BLOCKED: 1 } };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/me') return signedIn ? Response.json(profile) : new Response('', { status: 401 });
    if (url === '/api/browse/R1') return missing ? Response.json({ error: { code: 'NOT_FOUND' } }, { status: 404 }) : Response.json(menu);
    if (url === '/api/cart') return Response.json(currentCart);
    if (url.startsWith('/api/cart/items')) {
      const body = JSON.parse(String(init?.body)); mutations.push({ url, body });
      if (mutationError && !body.replace_cart) return Response.json({ error: { code: mutationError, message: 'INTERNAL_MESSAGE', next_step: 'Ask the user to send replace_cart.' } }, { status: 409 });
      const quantity = Number(body.quantity);
      currentCart = { ...cart, items: quantity ? [{ dish, quantity, line_total: quantity === 1 ? 343 : 544 }] : [], total: quantity === 1 ? 343 : quantity ? 544 : 0 };
      return Response.json(currentCart);
    }
    throw new Error(`Unexpected fetch: ${url}`);
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('shows profile safety, all duplicate dishes, and server menu details', async () => {
  const view = await mount();
  expect(screen.getByText('Showing dishes that fit: vegetarian, no peanuts')).toBeTruthy();
  expect(screen.getByText('Some dishes are hidden because of your diet or allergies')).toBeTruthy();
  expect(screen.getAllByRole('heading', { name: dish.name })).toHaveLength(2);
  expect(within(row()).getByText('Spicy')).toBeTruthy();
  expect(within(row()).getByText('Contains gluten')).toBeTruthy();
  expect(screen.getByText(/9–9/)).toBeTruthy();
  expect(view.container.textContent).not.toMatch(/demo|spice level|DIET_BLOCKED/);
});

it('sends a guest Add to the sign-in return path', async () => {
  signedIn = false; menu.signed_in = false; menu.profile_rules = null;
  menu.restaurant = { ...restaurant, city: 'Mumbai', deliverable: false };
  await mount();
  expect(screen.getByText("Sign in to hide dishes that don't fit your diet or allergies.")).toBeTruthy();
  expect(screen.queryByText(/doesn't deliver/)).toBeNull();
  fireEvent.click(add());
  expect(navigation.push).toHaveBeenCalledWith('/signin?next=%2Frestaurants%2FR1');
  expect(mutations).toHaveLength(0);
});

it('keeps an undeliverable menu readable after a guest signs in and offers restaurants in the account city', async () => {
  signedIn = false; menu.signed_in = false; menu.profile_rules = null;
  menu.restaurant = { ...restaurant, city: 'Mumbai', deliverable: false };
  await mount();
  expect(add()).toBeTruthy();
  signedIn = true; menu.signed_in = true; menu.profile_rules = { diet: 'veg', allergens: ['peanut'] };
  await act(async () => store.refreshUser());
  expect(await screen.findByText("Dosa stall doesn't deliver to your address in Bengaluru.")).toBeTruthy();
  expect(screen.getByRole('link', { name: 'See restaurants in Bengaluru' }).getAttribute('href')).toBe('/');
  expect(screen.queryByRole('button', { name: /^Add / })).toBeNull();
  expect(screen.getAllByRole('heading', { name: dish.name })).toHaveLength(2);
  expect(within(row()).getByText('₹343')).toBeTruthy();
  expect(mutations).toHaveLength(0);
});

it('hides quantity controls too when the signed-in restaurant is undeliverable', async () => {
  menu.restaurant = { ...restaurant, deliverable: false };
  currentCart = cart;
  await mount();
  expect(screen.queryAllByRole('button', { name: /^(Add|Increase|Decrease) / })).toHaveLength(0);
});

it('keeps the current cart without sending a replacement', async () => {
  mutationError = 'CART_HAS_OTHER_RESTAURANT';
  currentCart = { ...cart, restaurant: { ...restaurant, id: 'other', name: 'Rice kitchen' } };
  await mount(); fireEvent.click(within(screen.getAllByRole('article')[1]).getByRole('button', { name: `Add ${dish.name}` }));
  const dialog = await screen.findByRole('dialog', { name: 'Start a new cart?' });
  expect(dialog.textContent).toContain('Your cart has food from Rice kitchen. Adding this will remove it.');
  const keep = within(dialog).getByRole('button', { name: 'Keep current cart' });
  expect(document.activeElement).toBe(keep);
  fireEvent.keyDown(keep, { key: 'Tab' });
  expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Start new cart' }));
  fireEvent.keyDown(document.activeElement!, { key: 'Tab', shiftKey: true });
  expect(document.activeElement).toBe(keep);
  fireEvent.click(keep);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(mutations).toHaveLength(1);
  expect(mutations[0].body.replace_cart).toBeUndefined();
});

it('replaces a cart only after Start new cart is chosen', async () => {
  mutationError = 'CART_HAS_OTHER_RESTAURANT';
  await mount(); fireEvent.click(add());
  const dialog = await screen.findByRole('dialog');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Start new cart' }));
  await waitFor(() => expect(mutations).toHaveLength(2));
  expect(mutations[0].body.replace_cart).toBeUndefined();
  expect(mutations[1].body).toMatchObject({ dish_id: 'D0001', quantity: 1, replace_cart: true });
  expect(await within(row()).findByRole('group', { name: dish.name })).toBeTruthy();
});

it('follows store changes from Genie and shows the server total in the cart bar', async () => {
  await mount();
  await act(async () => store.setCart({ ...cart, items: [{ ...cart.items[0], quantity: 2, line_total: 544 }], total: 544 }));
  expect(within(row()).getByRole('status').textContent).toBe('2');
  expect(screen.getByRole('link', { name: /2 items · ₹544.*View cart/ }).getAttribute('href')).toBe('/cart');
  await act(async () => store.setCart({ ...cart, items: [], total: 0 }));
  expect(add()).toBeTruthy();
  expect(screen.queryByRole('link', { name: /View cart/ })).toBeNull();
});

it('uses the returned quantity for Add, increase, decrease and removal', async () => {
  await mount(); fireEvent.click(add());
  await waitFor(() => expect(within(row()).getByRole('status').textContent).toBe('1'));
  fireEvent.click(within(row()).getByRole('button', { name: `Increase ${dish.name}` }));
  await waitFor(() => expect(within(row()).getByRole('status').textContent).toBe('2'));
  fireEvent.click(within(row()).getByRole('button', { name: `Decrease ${dish.name}` }));
  await waitFor(() => expect(within(row()).getByRole('status').textContent).toBe('1'));
  fireEvent.click(within(row()).getByRole('button', { name: `Decrease ${dish.name}` }));
  expect(await within(row()).findByRole('button', { name: `Add ${dish.name}` })).toBeTruthy();
  expect(mutations.map(change => change.body.quantity)).toEqual([1, 2, 1, 0]);
});

it('shows Closed now instead of Add for a closed restaurant', async () => {
  menu.restaurant = { ...restaurant, is_open: false };
  await mount();
  expect(screen.getAllByText(/Closed now/)).toHaveLength(3);
  expect(screen.queryByRole('button', { name: /^Add / })).toBeNull();
});

it('keeps errors beside the dish in customer words and lets the person retry', async () => {
  mutationError = 'OVER_MAX_TOTAL';
  await mount(); fireEvent.click(add());
  const error = await within(row()).findByRole('alert');
  expect(error.textContent).toMatch(/budget.*Remove an item/i);
  expect(error.textContent).not.toMatch(/INTERNAL_MESSAGE|Ask the user|replace_cart/);
  expect(within(screen.getAllByRole('article')[1]).queryByRole('alert')).toBeNull();
  mutationError = null; fireEvent.click(add());
  expect(await within(row()).findByRole('group', { name: dish.name })).toBeTruthy();
});

it('disables only the dish being changed', async () => {
  const original = vi.mocked(fetch).getMockImplementation()!;
  let finish!: (response: Response) => void;
  vi.mocked(fetch).mockImplementation((url, init) => String(url).startsWith('/api/cart/items') ? new Promise(resolve => { finish = resolve; }) : original(url, init));
  await mount(); fireEvent.click(add());
  await waitFor(() => expect((add() as HTMLButtonElement).disabled).toBe(true));
  expect((within(screen.getAllByRole('article')[1]).getByRole('button') as HTMLButtonElement).disabled).toBe(false);
  await act(async () => finish(Response.json(cart)));
});

it('returns to the exact results and rejects external back links', async () => {
  navigation.query = new URLSearchParams('from=%2F%3Fcity%3DPune%26q%3Ddosa');
  const view = await mount();
  expect(screen.getByRole('link', { name: 'Back to results' }).getAttribute('href')).toBe('/?city=Pune&q=dosa');
  navigation.query = new URLSearchParams('from=https://evil.test');
  view.rerender(<StoreProvider>{await RestaurantPage({ params: Promise.resolve({ id: 'R1' }) })}<Probe /></StoreProvider>);
  expect(screen.getByRole('link', { name: 'Back to results' }).getAttribute('href')).toBe('/');
});

it('searches within the menu, filters vegetarian dishes and sorts by server values', async () => {
  menu.dishes.push({ ...dish, id: 'D3', name: 'Egg rice', veg_type: 'egg', price: 160, rating: 4, eta_minutes: 15 });
  await mount();
  fireEvent.change(screen.getByLabelText('Sort dishes'), { target: { value: 'price' } });
  expect(screen.getAllByRole('article')[0].textContent).toContain('Egg rice');
  fireEvent.change(screen.getByLabelText('Sort dishes'), { target: { value: 'fastest' } });
  expect(screen.getAllByRole('article')[0].textContent).toContain('Egg rice');
  fireEvent.change(screen.getByLabelText('Sort dishes'), { target: { value: 'recommended' } });
  expect(screen.getAllByRole('article')[0].textContent).toContain('₹343');
  fireEvent.click(screen.getByLabelText('Veg only'));
  expect(screen.queryByRole('heading', { name: 'Egg rice' })).toBeNull();
  fireEvent.change(screen.getByLabelText('Search within the menu'), { target: { value: 'missing dish' } });
  expect(screen.getByText(/No dishes match/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Clear menu filters' }));
  expect(screen.getAllByRole('article')).toHaveLength(3);
});

it('loads the menu again when the profile changes', async () => {
  await mount();
  const original = vi.mocked(fetch).getMockImplementation()!;
  menu = { ...menu, profile_rules: { diet: 'jain', allergens: [] }, dishes: [] };
  vi.mocked(fetch).mockImplementation((url, init) => url === '/api/me' ? Promise.resolve(Response.json({ ...profile, diet: 'jain' })) : original(url, init));
  await act(async () => store.refreshUser());
  expect(await screen.findByText('Showing dishes that fit: Jain')).toBeTruthy();
  expect(screen.queryByRole('heading', { name: dish.name })).toBeNull();
  expect(vi.mocked(fetch).mock.calls.filter(([url]) => url === '/api/browse/R1')).toHaveLength(2);
});

it('gives an unknown restaurant a helpful route home', async () => {
  missing = true; await mount();
  expect(screen.getByRole('link', { name: 'Browse restaurants' }).getAttribute('href')).toBe('/');
  expect(screen.queryByRole('button', { name: /^Add / })).toBeNull();
});

it('offers a working retry after a menu connection error', async () => {
  let failing = true;
  const original = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation((url, init) => url === '/api/browse/R1' && failing
    ? Promise.resolve(new Response('', { status: 503 })) : original(url, init));
  render(<StoreProvider>{await RestaurantPage({ params: Promise.resolve({ id: 'R1' }) })}</StoreProvider>);
  expect((await screen.findByRole('alert')).textContent).toMatch(/connection.*try again/i);
  failing = false; fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByRole('heading', { name: restaurant.name })).toBeTruthy();
});

it('shows an exact hidden count when only one reason applies', async () => {
  menu.hidden_by_reason = { DIET_BLOCKED: 0, ALLERGEN_BLOCKED: 1 };
  await mount();
  expect(screen.getByText('1 dish is hidden because of your diet or allergies')).toBeTruthy();
});


it.each([
  ['09:00-23:00', true, 'Open until 23:00'],
  ['22:00-02:00', true, 'Open until 02:00'],
  ['09:00-23:00', false, 'Closed now · 09:00-23:00'],
  ['9–9', true, '9–9'],
  ['9:00-23:00', true, '9:00-23:00'],
  ['24:00-25:00', true, '24:00-25:00'],
  ['09:60-23:00', true, '09:60-23:00'],
  ['Daily 09:00-23:00', true, 'Daily 09:00-23:00'],
])('shows hours without guessing for %s (open: %s)', async (hours, open, expected) => {
  menu.restaurant = { ...restaurant, open_hours: hours, is_open: open };
  const view = await mount();
  const header = view.container.querySelector('header')!;
  expect(header.querySelector('p')?.textContent?.replace('20 minutes', '')).toContain(`South Indian · ★ 4.5 · 20 min · ${expected}`);
  expect(header.querySelectorAll('p')).toHaveLength(1);
  expect(within(header).getByText('20 minutes', { selector: '.sr-only' })).toBeTruthy();
  expect(document.title).toBe('Dosa stall · Twiggy');
});

it.each([
  [0, 0, null],
  [1, 0, '1 dish is hidden because of your diet or allergies'],
  [0, 5, '5 dishes are hidden because of your diet or allergies'],
  [3, 2, 'Some dishes are hidden because of your diet or allergies'],
])('explains hidden dishes without counting overlaps: %s, %s', async (diet, allergy, expected) => {
  menu.hidden_by_reason = { DIET_BLOCKED: diet, ALLERGEN_BLOCKED: allergy };
  await mount();
  const note = screen.getByText('Showing dishes that fit: vegetarian, no peanuts').parentElement!;
  if (expected) expect(within(note).getByText(expected)).toBeTruthy();
  else expect(note.textContent).not.toContain('hidden');
  expect(note.textContent).not.toMatch(/\d+–\d+/);
});
