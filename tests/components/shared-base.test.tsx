// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { FoodPhoto } from '@/components/food-photo';
import { Icon } from '@/components/icons';
import { RestaurantCard } from '@/components/restaurant-card';
import { DishCard } from '@/components/dish-card';
import { Button, Chip, EmptyState, QuantityStepper, RatingBadge, Skeleton, ToastHost, toast } from '@/components/ui';
import Shell from '@/components/shell';
import { cart, dish, profile, restaurant } from './fixtures';

const navigation = vi.hoisted(() => ({ push: vi.fn(), query: new URLSearchParams(), pathname: '/' }));
const state = vi.hoisted(() => ({ store: {} as Record<string, unknown> }));
vi.mock('next/navigation', () => ({ useRouter: () => navigation, usePathname: () => navigation.pathname, useSearchParams: () => navigation.query }));
vi.mock('@/components/store', () => ({ useStore: () => state.store, useGenieSession: () => ({ epoch: 0, mock: false, setMock: vi.fn() }) }));
vi.mock('@/components/chat', () => ({ default: () => null }));
beforeEach(() => {
  navigation.query = new URLSearchParams(); navigation.pathname = '/'; vi.clearAllMocks();
  state.store = { user: null, ready: true, cart: null, genieOpen: false, openGenie: vi.fn(), signInPath: (next = '/') => `/signin?next=${encodeURIComponent(next)}`, setQuantity: vi.fn() };
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers(); });

it('loads a decorative responsive photo, falls back on error, and retries a new food', () => {
  const view = render(<FoodPhoto food="Masala Dosa (Large)" ratio="1 / 1" sizes="144px" />);
  const img = view.container.querySelector('img')!;
  expect(img.alt).toBe(''); expect(img.getAttribute('loading')).toBe('lazy');
  expect(img.srcset).toContain('masala-dosa-320.webp 320w');
  fireEvent.error(img);
  expect(view.container.querySelector('img')).toBeNull();
  expect(view.container.textContent).toBe('M');
  view.rerender(<FoodPhoto food="Idli Sambar" ratio="16 / 10" sizes="300px" priority />);
  expect(view.container.querySelector('img')?.getAttribute('loading')).toBe('eager');
  expect(view.container.querySelector('img')?.getAttribute('fetchpriority')).toBe('high');
});
it('handles unknown restaurants without requesting a broken path', () => {
  const view = render(<FoodPhoto restaurantId="unknown" ratio="16 / 10" sizes="300px" />);
  expect(view.container.querySelector('img')).toBeNull();
  expect(view.container.textContent).toBe('T');
});
it('renders a restaurant entry using real price, rating, time and closed hours', () => {
  const item = { restaurant, eta_minutes: 25, from_price: 228, matches: [] };
  const view = render(<RestaurantCard item={item} href="/restaurants/R1" layout="rail" priority />);
  expect(screen.getByRole('link', { name: /Dosa stall/ }).getAttribute('href')).toBe('/restaurants/R1');
  expect(screen.getByText('from ₹228')).toBeTruthy();
  expect(screen.getByLabelText('4.5 out of 5')).toBeTruthy();
  expect(screen.getByText('25 min')).toBeTruthy();
  view.rerender(<RestaurantCard item={{ ...item, restaurant: { ...restaurant, is_open: false, open_hours: '10:00-23:00' } }} href="/restaurants/R1" layout="grid" />);
  expect(screen.getByText('Opens 10:00')).toBeTruthy();
});
it('renders dish safety metadata and sends guest Add to sign in', () => {
  render(<DishCard dish={{ ...dish, eta_minutes: 25 }} restaurant={restaurant} layout="row" signInNext="/restaurants/R1" />);
  expect(screen.getByRole('heading', { name: dish.name })).toBeTruthy();
  expect(screen.getByRole('img', { name: 'Vegetarian' })).toBeTruthy();
  expect(screen.getByText('Contains gluten')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: `Add ${dish.name}` }));
  expect(navigation.push).toHaveBeenCalledWith('/signin?next=%2Frestaurants%2FR1');
});
it('turns ADD into a stepper without changing the dish action contract', async () => {
  state.store.user = profile;
  const setQuantity = vi.fn().mockResolvedValue(cart); state.store.setQuantity = setQuantity;
  const view = render(<DishCard dish={dish} restaurant={restaurant} layout="tile" signInNext="/restaurants/R1" />);
  const add = screen.getByRole('button', { name: `Add ${dish.name}` }); expect(add.textContent).toBe('ADD');
  await act(async () => fireEvent.click(add)); expect(setQuantity).toHaveBeenCalledWith(dish.id, 1, undefined);
  state.store.cart = cart;
  view.rerender(<DishCard dish={dish} restaurant={restaurant} layout="tile" signInNext="/restaurants/R1" />);
  const stepper = screen.getByRole('group', { name: dish.name });
  expect(within(stepper).getByText('1')).toBeTruthy();
  await act(async () => fireEvent.click(within(stepper).getByRole('button', { name: `Increase ${dish.name}` })));
  expect(setQuantity).toHaveBeenLastCalledWith(dish.id, 2, undefined);
});
it('keeps Add unavailable for closed or undeliverable restaurants', () => {
  const view = render(<DishCard dish={dish} restaurant={{ ...restaurant, is_open: false }} layout="row" signInNext="/" />);
  expect(screen.getByText('Closed now')).toBeTruthy(); expect(screen.queryByRole('button')).toBeNull();
  state.store.user = profile;
  view.rerender(<DishCard dish={dish} restaurant={{ ...restaurant, deliverable: false }} layout="row" signInNext="/" />);
  expect(screen.queryByRole('button')).toBeNull();
});
it('provides a guest city chooser and signed-in address in the header', () => {
  navigation.query = new URLSearchParams('city=Pune');
  const view = render(<Shell><main id="main" /></Shell>);
  fireEvent.click(screen.getByRole('button', { name: /Change city.*Pune/ }));
  fireEvent.click(screen.getByRole('menuitemradio', { name: 'Mumbai' }));
  expect(navigation.push).toHaveBeenCalledWith('/?city=Mumbai');
  state.store.user = profile;
  view.rerender(<Shell><main id="main" /></Shell>);
  expect(screen.getByRole('link', { name: /Deliver to.*MG Road/ }).getAttribute('href')).toBe('/account');
  expect(screen.queryByRole('button', { name: /Change city/ })).toBeNull();
  expect(screen.getByRole('navigation', { name: 'Mobile navigation' }).querySelectorAll('a,button')).toHaveLength(5);
  expect(screen.getByRole('link', { name: 'Photo credits' }).getAttribute('href')).toBe('/credits');
  expect(screen.getByText('Photos show the kind of food, not the exact plate.')).toBeTruthy();
  expect(screen.getByText('Preview release. Payments and deliveries are simulated.')).toBeTruthy();
});
it('preserves button width while busy, stepper bounds and shared variants', () => {
  function Counter() { const [quantity, setQuantity] = useState(0); return <QuantityStepper quantity={quantity} onChange={setQuantity} />; }
  const view = render(<><Button busy>Save</Button><Counter /><RatingBadge rating={3.2} /><Chip selected onClick={() => {}}>Veg only</Chip><Skeleton variant="restaurant-card" /><EmptyState title="Choose something delicious" action={<Button>Browse food</Button>} /></>);
  expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole('button', { name: 'Decrease Quantity' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Increase Quantity' }));
  expect(within(screen.getByRole('group', { name: 'Quantity' })).getByRole('status').textContent).toBe('1');
  expect(screen.getByRole('button', { name: 'Veg only' }).getAttribute('aria-pressed')).toBe('true');
  expect(view.container.querySelector('.rating-badge--low')).toBeTruthy();
});
it('shows one toast at a time and dismisses it', () => {
  vi.useFakeTimers(); render(<ToastHost />);
  act(() => { toast('Added to cart'); toast('Cart updated'); });
  expect(screen.queryByText('Added to cart')).toBeNull(); expect(screen.getByRole('status').textContent).toContain('Cart updated');
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss notification' }));
  expect(screen.queryByText('Cart updated')).toBeNull();
});
it('draws every icon with the same stroke and hides decorative SVGs', () => {
  const view = render(<Icon name="scooter" />);
  expect(view.container.querySelector('svg')?.getAttribute('stroke-width')).toBe('1.75');
  expect(view.container.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
});

it('supports keyboard city navigation and restores focus on Escape', () => {
  render(<Shell><main id="main" /></Shell>);
  const trigger = screen.getByRole('button', { name: /Change city/ });
  trigger.focus(); fireEvent.keyDown(trigger, { key: 'ArrowDown' });
  expect(document.activeElement).toBe(screen.getByRole('menuitemradio', { name: 'Bengaluru' }));
  fireEvent.keyDown(document.activeElement!, { key: 'End' });
  expect(document.activeElement).toBe(screen.getByRole('menuitemradio', { name: 'Pune' }));
  fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
  expect(document.activeElement).toBe(screen.getByRole('menuitemradio', { name: 'Bengaluru' }));
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  expect(screen.queryByRole('menu')).toBeNull(); expect(document.activeElement).toBe(trigger);
});
it('remounts both cart badges when the quantity changes', () => {
  state.store.user = profile; state.store.cart = cart;
  const view = render(<Shell><main id="main" /></Shell>);
  const before = screen.getAllByLabelText('1 items'); expect(before).toHaveLength(2);
  state.store.cart = { ...cart, items: [{ ...cart.items[0], quantity: 2 }] };
  view.rerender(<Shell><main id="main" /></Shell>);
  expect(screen.getAllByLabelText('2 items')).toHaveLength(2);
  for (const badge of before) expect(badge.isConnected).toBe(false);
});
it('disables a stepper at the upper quantity limit and during a pending change', () => {
  const onChange = vi.fn();
  const view = render(<QuantityStepper quantity={20} onChange={onChange} />);
  fireEvent.click(screen.getByRole('button', { name: 'Increase Quantity' })); expect(onChange).not.toHaveBeenCalled();
  view.rerender(<QuantityStepper quantity={3} busy onChange={onChange} />);
  expect((screen.getByRole('button', { name: 'Decrease Quantity' }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole('button', { name: 'Increase Quantity' }) as HTMLButtonElement).disabled).toBe(true);
});

it('falls back when an image has already failed before hydration attaches handlers', () => {
  vi.spyOn(HTMLImageElement.prototype, 'complete', 'get').mockReturnValue(true);
  vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockReturnValue(0);
  const view = render(<FoodPhoto food="Idli Sambar" ratio="1 / 1" sizes="144px" />);
  expect(view.container.querySelector('img')).toBeNull();
  expect(view.container.textContent).toBe('I');
});
