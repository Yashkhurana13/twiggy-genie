// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import Cart from '@/components/cart';
import OrderDetail from '@/components/order-detail';
import { StoreProvider, useStore } from '@/components/store';
import type { CartOut } from '@/core/schemas';
import { cart, order, profile } from './fixtures';

const navigation = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => navigation, usePathname: () => '/cart' }));
const secondDish = { ...cart.items[0].dish, id: 'D0002', name: 'Idli' };
const secondItem = { dish: secondDish, quantity: 1, line_total: 343 };
const emptyCart = { ...cart, items: [], restaurant: null, total: 0 };
let serverCart: CartOut;
let pauseAddition: Promise<void> | undefined;
const missing = () => Response.json({ error: { code: 'NOT_FOUND', message: 'That dish is not in your cart.' } }, { status: 404 });
function SharedCart() { return <output data-testid="shared-cart">{JSON.stringify(useStore().cart)}</output>; }
const sharedCart = (): CartOut => JSON.parse(screen.getByTestId('shared-cart').textContent!);
const cartRequests = () => vi.mocked(fetch).mock.calls.filter(([url]) => String(url).startsWith('/api/cart')).map(([url, init]) => `${init?.method ?? 'GET'} ${url}`);

beforeEach(() => {
  vi.clearAllMocks(); serverCart = cart; pauseAddition = undefined;
  HTMLElement.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/me') return Response.json(profile);
    if (url === '/api/cart') return Response.json(serverCart);
    if (url === '/api/orders/O1') return Response.json({ ...order, status: 'DELIVERED', can_cancel: false, items: [...order.items, { ...order.items[0], dish_id: 'D0002', name: 'Idli', quantity: 2, line_total: 686 }], total: 1029 });
    if (url === '/api/orders/preview') return Response.json({ ...serverCart, address: profile.addressText, confirmation_id: 'bill', expires_at: new Date(Date.now() + 600000).toISOString(), needs_acknowledgement: false, reasons: [] });
    if (url.startsWith('/api/cart/items')) {
      const body = JSON.parse(init!.body as string);
      const id = init?.method === 'POST' ? body.dish_id : decodeURIComponent(url.split('/').at(-1)!);
      if (init?.method === 'POST') await pauseAddition;
      const existing = serverCart.items.find(item => item.dish.id === id);
      if (init?.method === 'PATCH' && !existing) return missing();
      const dish = id === 'D0002' ? secondDish : cart.items[0].dish;
      const quantity = body.quantity + (init?.method === 'POST' ? existing?.quantity ?? 0 : 0);
      const items = [...serverCart.items.filter(item => item.dish.id !== id), { dish, quantity, line_total: quantity * 343 }];
      serverCart = { ...cart, items, total: items.reduce((sum, item) => sum + item.line_total, 0) };
      return Response.json(serverCart);
    }
    throw new Error(`Unexpected ${url}`);
  }));
});
afterEach(() => { cleanup(); Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView'); vi.unstubAllGlobals(); });

it('sets an absolute quantity for a dish added externally after the local cart loaded', async () => {
  const { result } = renderHook(() => useStore(), { wrapper: StoreProvider });
  await waitFor(() => expect(result.current.cart).toEqual(cart));
  serverCart = { ...cart, items: [...cart.items, secondItem], total: 686 };
  vi.mocked(fetch).mockClear();
  await act(async () => result.current.setQuantity('D0002', 2));
  expect(serverCart.items.find(item => item.dish.id === 'D0002')?.quantity).toBe(2);
  expect(result.current.cart).toEqual(serverCart);
  expect(cartRequests()).toEqual(['GET /api/cart', 'PATCH /api/cart/items/D0002']);
});

it('uses one PATCH without an extra GET for a dish already in the browser cart', async () => {
  const { result } = renderHook(() => useStore(), { wrapper: StoreProvider });
  await waitFor(() => expect(result.current.cart).toEqual(cart));
  vi.mocked(fetch).mockClear();
  await act(async () => result.current.setQuantity('D0001', 2));
  expect(serverCart.items[0].quantity).toBe(2);
  expect(cartRequests()).toEqual(['PATCH /api/cart/items/D0001']);
});

it.each([false, true])('reads and chooses once after a PATCH reports a missing dish (present on reread: %s)', async present => {
  const { result } = renderHook(() => useStore(), { wrapper: StoreProvider });
  await waitFor(() => expect(result.current.cart).toEqual(cart));
  const original = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockClear().mockImplementationOnce(async () => {
    serverCart = present ? cart : emptyCart;
    return missing();
  }).mockImplementation(original);
  await act(async () => result.current.setQuantity('D0001', 2));
  expect(serverCart.items[0].quantity).toBe(2);
  expect(result.current.cart).toEqual(serverCart);
  expect(cartRequests()).toEqual(['PATCH /api/cart/items/D0001', 'GET /api/cart', present ? 'PATCH /api/cart/items/D0001' : 'POST /api/cart/items']);
});

it('does not loop if the retried PATCH also reports a missing dish', async () => {
  const { result } = renderHook(() => useStore(), { wrapper: StoreProvider });
  await waitFor(() => expect(result.current.cart).toEqual(cart));
  const original = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockClear().mockImplementation(async (url, init) => init?.method === 'PATCH' ? missing() : original(url, init));
  await act(async () => { await expect(result.current.setQuantity('D0001', 2)).rejects.toMatchObject({ code: 'NOT_FOUND' }); });
  expect(cartRequests()).toEqual(['PATCH /api/cart/items/D0001', 'GET /api/cart', 'PATCH /api/cart/items/D0001']);
});

it('synchronizes the shared cart with an open bill and raises an externally added dish from one to two', async () => {
  render(<StoreProvider><Cart /><SharedCart /></StoreProvider>);
  const review = await screen.findByRole('button', { name: /^Review order · ₹/ });
  serverCart = { ...cart, items: [...cart.items, secondItem], total: 686 };
  fireEvent.click(review);
  await screen.findByRole('region', { name: 'Review your order' });
  expect.soft(sharedCart()).toEqual(serverCart);
  fireEvent.click(within(screen.getByRole('group', { name: 'Idli quantity' })).getByRole('button', { name: /Increase/ }));
  await waitFor(() => expect(screen.getByRole('button', { name: /^Review order · ₹/ }).hasAttribute('disabled')).toBe(false));
  expect(serverCart.items.find(item => item.dish.id === 'D0002')?.quantity).toBe(2);
  expect(sharedCart()).toEqual(serverCart);
});

it('orders A×1 and B×2 again after an in-flight menu add of B×1 when A is already enough', async () => {
  let finishAddition!: () => void;
  let addition!: Promise<CartOut>;
  pauseAddition = new Promise(resolve => { finishAddition = resolve; });
  function MenuAdd() {
    const { setQuantity } = useStore();
    return <button onClick={() => { addition = setQuantity('D0002', 1); }}>Add Idli</button>;
  }
  render(<StoreProvider><OrderDetail id="O1" /><MenuAdd /><SharedCart /></StoreProvider>);
  const again = await screen.findByRole('button', { name: 'Order again' });
  await waitFor(() => expect(sharedCart()).toEqual(cart));
  fireEvent.click(screen.getByRole('button', { name: 'Add Idli' }));
  await waitFor(() => expect(cartRequests()).toContain('POST /api/cart/items'));
  const requestsWhileSaving = cartRequests();
  await act(async () => fireEvent.click(again));
  expect.soft(cartRequests()).toEqual(requestsWhileSaving);
  await act(async () => { finishAddition(); await addition; });
  await waitFor(() => expect(navigation.push).toHaveBeenCalledWith('/cart'));
  expect(serverCart.items.find(item => item.dish.id === 'D0001')?.quantity).toBe(1);
  expect(serverCart.items.find(item => item.dish.id === 'D0002')?.quantity).toBe(2);
  expect(sharedCart()).toEqual(serverCart);
});
