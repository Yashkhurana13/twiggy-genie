// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import Cart from '@/components/cart';
import OrderDetail from '@/components/order-detail';
import { StoreProvider, useStore } from '@/components/store';
import type { CartOut, PreviewOut } from '@/core/schemas';
import { cart, profile, order } from './fixtures';
import { installDialogSupport } from './dialog-support';

const nav = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
const scrollIntoView = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => nav, usePathname: () => '/cart' }));
class Events extends EventTarget {
  static instances: Events[] = [];
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  close = vi.fn();
  constructor(public url: string) { super(); Events.instances.push(this); }
}
class Channel extends EventTarget {
  static instances: Channel[] = [];
  postMessage = vi.fn(); close = vi.fn();
  constructor(public name: string) { super(); Channel.instances.push(this); }
}
let serverCart: CartOut;
let preview: PreviewOut;
let place: () => Promise<Response>;
let previewResponse: () => Promise<Response>;
let detail: typeof order;
let unavailable: string;
const posts = () => vi.mocked(fetch).mock.calls.filter(([url, init]) => url === '/api/orders' && init?.method === 'POST');
function Shared() { const store = useStore(); return <><button onClick={() => store.setCart({ ...cart, total: 686 })}>Genie changes cart</button><output data-testid="total">{store.cart?.total ?? 'empty'}</output></>; }
async function mount(page = <Cart />) { const view = render(<StoreProvider>{page}<Shared /></StoreProvider>); await waitFor(() => expect(screen.getByTestId('total').textContent).not.toBe('empty')); return view; }
async function review() { fireEvent.click(await screen.findByRole('button', { name: /^Review order · ₹/ })); await screen.findByRole('region', { name: 'Review your order' }); }
function error(code: string) { return Response.json({ error: { code, message: code, next_step: 'Review again.' } }, { status: 409 }); }
beforeEach(() => {
  installDialogSupport();
  vi.clearAllMocks(); Events.instances = []; Channel.instances = [];
  HTMLElement.prototype.scrollIntoView = scrollIntoView;
  serverCart = cart; detail = order; unavailable = '';
  preview = { ...cart, address: profile.addressText, confirmation_id: 'never-display-this-secret', expires_at: new Date(Date.now() + 600000).toISOString(), needs_acknowledgement: false, reasons: [] };
  place = async () => Response.json(order); previewResponse = async () => Response.json(preview);
  vi.stubGlobal('EventSource', Events); vi.stubGlobal('BroadcastChannel', Channel);
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    if (input === '/api/me') return Response.json(profile);
    if (input === '/api/cart' && init?.method === 'DELETE') { serverCart = { ...cart, items: [], total: 0 }; return Response.json({ ok: true }); }
    if (input === '/api/cart') return Response.json(serverCart);
    if (input === '/api/orders/preview') return previewResponse();
    if (input === '/api/orders' && init?.method === 'POST') return place();
    if (input === '/api/orders/O1/cancel') { detail = { ...order, status: 'CANCELLED', can_cancel: false }; return Response.json(detail); }
    if (input === '/api/orders/O1') return Response.json(detail);
    if (input.startsWith('/api/cart/items')) {
      const body = JSON.parse(init?.body as string);
      if (!body.replace_cart && serverCart.restaurant?.id === 'R2') return error('CART_HAS_OTHER_RESTAURANT');
      if (body.dish_id === unavailable) return error('NOT_FOUND');
      serverCart = { ...cart, items: cart.items.map(item => ({ ...item, quantity: body.quantity })) }; return Response.json(serverCart);
    }
    throw new Error(`Unexpected ${input}`);
  }));
});
afterEach(() => { cleanup(); Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView'); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
it.each([
  { phone: true, reduced: false, block: 'end', behavior: 'smooth' },
  { phone: true, reduced: true, block: 'end', behavior: 'instant' },
  { phone: false, reduced: false, block: 'nearest', behavior: 'smooth' },
  { phone: false, reduced: true, block: 'nearest', behavior: 'instant' },
])('scrolls the whole bill once on opening (phone=$phone, reduced=$reduced) and focuses its heading', async ({ phone, reduced, block, behavior }) => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(max-width: 760px)' ? phone : reduced }));
  const focus = vi.spyOn(HTMLElement.prototype, 'focus');
  preview = { ...preview, total: 2345, needs_acknowledgement: true, reasons: ['ABOVE_2000'] };
  const view = await mount();
  expect(scrollIntoView).not.toHaveBeenCalled();
  await review();
  const bill = screen.getByRole('region', { name: 'Review your order' });
  const heading = within(bill).getByRole('heading', { name: 'Review your order' });
  expect(scrollIntoView).toHaveBeenCalledExactlyOnceWith({ block, behavior });
  expect(scrollIntoView.mock.contexts[0]).toBe(bill);
  expect(document.activeElement).toBe(heading);
  expect(focus).toHaveBeenCalledWith({ preventScroll: true });
  view.rerender(<StoreProvider><Cart /><Shared /></StoreProvider>);
  fireEvent.click(screen.getByRole('button', { name: /^Place order · ₹/ }));
  expect(screen.getByRole('button', { name: 'Yes, order for ₹2,345' })).toBeTruthy();
  expect(scrollIntoView).toHaveBeenCalledTimes(1);
  expect(focus).toHaveBeenCalledTimes(1);
});
it('shows the server bill, limits and release line without exposing its id or demo wording', async () => {
  serverCart = { ...cart, rules: { ...cart.rules, max_total: 300 } };
  const { container } = await mount(); expect(await screen.findByText('Checked for: vegetarian, no peanuts, up to ₹300')).toBeTruthy(); await review();
  expect(screen.getByText('Preview release. Payments and deliveries are simulated.')).toBeTruthy();
  expect(container.innerHTML).not.toContain(preview.confirmation_id); expect(container.textContent).not.toMatch(/demo/i);
  expect(screen.getByRole('link', { name: 'Dosa stall' }).getAttribute('href')).toBe('/restaurants/R1');
});
it.each(['Genie', 'quantity', 'other tab', 'focus'])('throws the bill away on a %s cart change', async source => {
  await mount(); await review();
  if (source === 'Genie') fireEvent.click(screen.getByRole('button', { name: 'Genie changes cart' }));
  if (source === 'quantity') fireEvent.click(screen.getByRole('button', { name: /Increase.*Mysore/ }));
  if (source === 'other tab') await act(async () => Channel.instances.find(c => c.name === 'twiggy:cart')!.dispatchEvent(new MessageEvent('message')));
  if (source === 'focus') { serverCart = { ...cart, total: 400 }; await act(async () => window.dispatchEvent(new Event('focus'))); }
  await waitFor(() => expect(screen.queryByRole('region', { name: 'Review your order' })).toBeNull());
  expect(posts()).toHaveLength(0); expect(await screen.findByText(/Review your order again/)).toBeTruthy();
  if (source === 'quantity') await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: /^Review order · ₹/ })));
});
it('rejects a pending preview if the cart changed before its response', async () => {
  let finish!: (response: Response) => void;
  previewResponse = () => new Promise(resolve => { finish = resolve; });
  await mount(); fireEvent.click(await screen.findByRole('button', { name: /^Review order · ₹/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Genie changes cart' }));
  await act(async () => finish(Response.json(preview)));
  expect(screen.queryByRole('button', { name: /^Place order · ₹/ })).toBeNull();
});
it('sends the exact acknowledgement total only from the second confirmation button', async () => {
  preview = { ...preview, total: 2345, needs_acknowledgement: true, reasons: ['ABOVE_2000', 'ABOVE_BUDGET'] };
  await mount(); await review(); fireEvent.click(screen.getByRole('button', { name: /^Place order · ₹/ }));
  expect(posts()).toHaveLength(0); expect(screen.getByText('This order is above ₹2,000 and your usual budget.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Yes, order for ₹2,345' }));
  await waitFor(() => expect(posts()).toHaveLength(1));
  expect(JSON.parse(posts()[0][1]!.body as string)).toEqual({ confirmation_id: preview.confirmation_id, acknowledge_total: 2345 });
});
it('double tapping Confirm sends one request and success reads the shared cart', async () => {
  let finish!: (response: Response) => void; place = () => new Promise(resolve => { finish = resolve; });
  await mount(); await review(); const button = screen.getByRole('button', { name: /^Place order · ₹/ });
  fireEvent.click(button); fireEvent.click(button); expect(posts()).toHaveLength(1);
  expect(JSON.parse(posts()[0][1]!.body as string)).toEqual({ confirmation_id: preview.confirmation_id });
  serverCart = { ...cart, items: [], total: 0 };
  await act(async () => finish(Response.json(order)));
  expect(screen.getByTestId('total').textContent).toBe('0'); expect(nav.push).toHaveBeenCalledWith('/orders/O1');
});
it('keeps items added while the order reply is delayed and navigates before the cart read finishes', async () => {
  let finishOrder!: (response: Response) => void, finishCart!: (response: Response) => void;
  place = () => new Promise(resolve => { finishOrder = resolve; });
  await mount(); await review(); fireEvent.click(screen.getByRole('button', { name: /^Place order · ₹/ }));
  serverCart = { ...cart, items: [{ ...cart.items[0], dish: { ...cart.items[0].dish, id: 'D0002', name: 'Fresh idli' } }], total: 343 };
  fireEvent.click(screen.getByRole('button', { name: 'Genie changes cart' }));
  const original = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (url, init) => url === '/api/cart' ? new Promise(resolve => { finishCart = resolve; }) : original(url, init));
  const changed = vi.fn(); window.addEventListener('twiggy:orders-changed', changed);
  try {
    await act(async () => finishOrder(Response.json(order)));
    expect(nav.push).toHaveBeenCalledWith('/orders/O1');
    await waitFor(() => expect(finishCart).toBeTypeOf('function'));
    await act(async () => finishCart(Response.json(serverCart)));
    expect(screen.getByRole('heading', { name: 'Fresh idli' })).toBeTruthy();
    expect(screen.getByTestId('total').textContent).toBe('343');
    expect(changed).toHaveBeenCalledOnce();
    const channel = Channel.instances.find(c => c.name === 'twiggy:orders')!;
    expect(channel.postMessage).toHaveBeenCalledWith(null); expect(channel.close).toHaveBeenCalled();
  } finally { window.removeEventListener('twiggy:orders-changed', changed); }
});
it('hides ordered items when the post-order cart read fails', async () => {
  await mount(); await review();
  const original = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (url, init) => url === '/api/cart' ? new Response('', { status: 503 }) : original(url, init));
  fireEvent.click(screen.getByRole('button', { name: /^Place order · ₹/ }));
  await waitFor(() => expect(nav.push).toHaveBeenCalledWith('/orders/O1'));
  await waitFor(() => expect(screen.queryByRole('region', { name: 'Cart items' })).toBeNull());
  expect(screen.getByTestId('total').textContent).toBe('empty');
});
it('does not retry a lost confirmation and links to orders without calling it a failure', async () => {
  place = async () => { throw new TypeError('Failed to fetch'); };
  await mount(); await review(); fireEvent.click(screen.getByRole('button', { name: /^Place order · ₹/ }));
  expect(await screen.findByText("We couldn't confirm whether your order went through. Check your orders before trying again.")).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Check your orders' }).getAttribute('href')).toBe('/orders');
  expect(screen.queryByRole('button', { name: /^Place order · ₹/ })).toBeNull(); expect(posts()).toHaveLength(1);
  expect(screen.getByTestId('total').textContent).toBe('343');
});
it.each(['CONFIRMATION_EXPIRED', 'CART_CHANGED', 'CONFIRMATION_USED', 'CONFIRMATION_INVALID'])('discards %s and keeps the cart for a new review', async code => {
  place = async () => error(code); await mount(); await review(); fireEvent.click(screen.getByRole('button', { name: /^Place order · ₹/ }));
  await waitFor(() => expect(screen.queryByRole('button', { name: /^Place order · ₹/ })).toBeNull());
  expect(screen.getByText(/Review your order again/)).toBeTruthy(); expect(screen.getByTestId('total').textContent).toBe('343'); expect(posts()).toHaveLength(1);
});
it('expires the bill before sending a confirmation', async () => {
  preview.expires_at = new Date(Date.now() - 1).toISOString(); await mount();
  fireEvent.click(await screen.findByRole('button', { name: /^Review order · ₹/ }));
  expect(await screen.findByText(/expired.*Review your order again/)).toBeTruthy(); expect(posts()).toHaveLength(0);
});
it('uses a safe dialog before clearing and returns focus on Escape', async () => {
  await mount(); const opener = await screen.findByRole('button', { name: 'Clear cart' });
  fireEvent.click(opener); fireEvent.click(opener);
  const dialog = await screen.findByRole('dialog', { name: 'Clear cart?' });
  expect(screen.getAllByRole('dialog')).toHaveLength(1);
  expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Keep cart' }));
  expect(vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(false);
  // The browser emits cancel when Escape is pressed on a native dialog.
  fireEvent(dialog, new Event('cancel', { bubbles: false, cancelable: true }));
  await waitFor(() => expect(document.activeElement).toBe(opener));
  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.click(opener);
  const action = within(await screen.findByRole('dialog')).getByRole('button', { name: 'Clear cart' });
  fireEvent.click(action); fireEvent.click(action);
  expect(await screen.findByText('Your cart is empty')).toBeTruthy();
  expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'DELETE')).toHaveLength(1);
});
it('keeps an order by default and cancels once after an explicit choice', async () => {
  const view = await mount(<OrderDetail id="O1" />); const button = await screen.findByRole('button', { name: 'Cancel order' });
  await waitFor(() => expect(Events.instances).toHaveLength(1));
  fireEvent.click(button); fireEvent.click(button);
  let dialog = await screen.findByRole('dialog');
  expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Keep order' }));
  fireEvent.click(within(dialog).getByRole('button', { name: 'Keep order' }));
  await waitFor(() => expect(document.activeElement).toBe(button));
  expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).endsWith('/cancel'))).toBe(false);
  fireEvent.click(button); dialog = await screen.findByRole('dialog');
  const action = within(dialog).getByRole('button', { name: 'Cancel order' }); fireEvent.click(action); fireEvent.click(action);
  await waitFor(() => expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url).endsWith('/cancel'))).toHaveLength(1));
  await screen.findByRole('heading', { name: 'Your order was cancelled' });
  const announcement = Channel.instances.find(c => c.name === 'twiggy:orders' && c.postMessage.mock.calls.length)!;
  expect(announcement.postMessage).toHaveBeenCalledExactlyOnceWith(null); expect(announcement.close).toHaveBeenCalledOnce();
  view.unmount(); expect(Events.instances[0].close).toHaveBeenCalled();
});
it.each(['DELIVERED', 'CANCELLED'] as const)('opens no stream for %s orders', async status => {
  detail = { ...order, status, can_cancel: false }; await mount(<OrderDetail id="O1" />);
  await screen.findByRole('button', { name: 'Order again' }); expect(Events.instances).toHaveLength(0);
  expect(screen.queryByText(/Arriving|Estimated arrival/)).toBeNull();
});
it('closes an active stream on leaving and preserves reconnect behaviour', async () => {
  const view = await mount(<OrderDetail id="O1" />); await waitFor(() => expect(Events.instances).toHaveLength(1));
  await act(async () => Events.instances[0].onerror?.()); expect(screen.getByText('Reconnecting to order updates…')).toBeTruthy();
  view.unmount(); expect(Events.instances[0].close).toHaveBeenCalled();
});
it('ignores an older detail reload after a newer cancellation without interrupting tracking', async () => {
  const view = await mount(<OrderDetail id="O1" />);
  await screen.findByRole('heading', { name: 'Your order has been placed' });
  const original = vi.mocked(fetch).getMockImplementation()!;
  const finishes: ((response: Response) => void)[] = [];
  vi.mocked(fetch).mockImplementation(async (url, init) => url === '/api/orders/O1' ? new Promise(resolve => finishes.push(resolve)) : original(url, init));
  await act(async () => window.dispatchEvent(new Event('twiggy:orders-changed')));
  await waitFor(() => expect(finishes).toHaveLength(1));
  expect(screen.queryByText('Getting your order…')).toBeNull(); expect(Events.instances[0].close).not.toHaveBeenCalled();
  await act(async () => window.dispatchEvent(new Event('twiggy:orders-changed')));
  await waitFor(() => expect(finishes).toHaveLength(2));
  await act(async () => finishes[1](Response.json({ ...order, status: 'CANCELLED', can_cancel: false })));
  await screen.findByRole('heading', { name: 'Your order was cancelled' });
  await act(async () => finishes[0](Response.json(order)));
  expect(screen.getByRole('heading', { name: 'Your order was cancelled' })).toBeTruthy(); view.unmount();
});
it('keeps a newer streamed status when an older reconnect read arrives', async () => {
  await mount(<OrderDetail id="O1" />);
  await screen.findByRole('heading', { name: 'Your order has been placed' });
  const original = vi.mocked(fetch).getMockImplementation()!;
  let finish!: (response: Response) => void;
  vi.mocked(fetch).mockImplementation(async (url, init) => url === '/api/orders/O1' ? new Promise(resolve => { finish = resolve; }) : original(url, init));
  let reconnect!: Promise<void>;
  act(() => { reconnect = Promise.resolve(Events.instances[0].onerror?.()); });
  await waitFor(() => expect(finish).toBeTypeOf('function'));
  await act(async () => Events.instances[0].onmessage?.({ data: JSON.stringify({ ...order, status: 'OUT_FOR_DELIVERY', can_cancel: false }) }));
  expect(screen.getByRole('heading', { name: 'Your food is on the way' })).toBeTruthy();
  await act(async () => { finish(Response.json(order)); await reconnect; });
  expect(screen.getByRole('heading', { name: 'Your food is on the way' })).toBeTruthy();
});
it('keeps a completed write when another tab requests a cart refresh during it', async () => {
  serverCart = { ...cart, items: [], total: 0 };
  const { result } = renderHook(() => useStore(), { wrapper: StoreProvider });
  await waitFor(() => expect(result.current.cart).toEqual(serverCart));
  const original = vi.mocked(fetch).getMockImplementation()!;
  let finish!: (response: Response) => void;
  const methods: string[] = [];
  vi.mocked(fetch).mockImplementation(async (url, init) => {
    if (String(url).startsWith('/api/cart/items')) {
      methods.push(init!.method!);
      if (methods.length === 1) return new Promise(resolve => { finish = resolve; });
    }
    return original(url, init);
  });
  let add!: Promise<CartOut>, update!: Promise<CartOut>;
  act(() => { add = result.current.setQuantity('D0001', 1); });
  await waitFor(() => expect(finish).toBeTypeOf('function'));
  await act(async () => Channel.instances.find(c => c.name === 'twiggy:cart')!.dispatchEvent(new MessageEvent('message')));
  act(() => { update = result.current.setQuantity('D0001', 2); });
  await act(async () => { serverCart = cart; finish(Response.json(cart)); await add; await update; });
  expect(methods).toEqual(['POST', 'PATCH']); expect(result.current.cart?.items[0].quantity).toBe(2);
});
it.each(['Genie', 'other tab'])('refreshes an open order cancelled in %s and cleans up order listeners', async source => {
  const view = await mount(<OrderDetail id="O1" />);
  await screen.findByRole('heading', { name: 'Your order has been placed' });
  detail = { ...order, status: 'CANCELLED', can_cancel: false };
  await act(async () => {
    if (source === 'Genie') window.dispatchEvent(new Event('twiggy:orders-changed'));
    else Channel.instances.find(c => c.name === 'twiggy:orders')?.dispatchEvent(new MessageEvent('message'));
  });
  expect(await screen.findByRole('heading', { name: 'Your order was cancelled' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Cancel order' })).toBeNull();
  expect(Events.instances[0].close).toHaveBeenCalled();
  const channel = Channel.instances.find(c => c.name === 'twiggy:orders')!;
  const remove = vi.spyOn(channel, 'removeEventListener'), removeWindow = vi.spyOn(window, 'removeEventListener');
  view.unmount(); expect(channel.close).toHaveBeenCalled();
  expect(remove).toHaveBeenCalledWith('message', expect.any(Function));
  expect(removeWindow).toHaveBeenCalledWith('twiggy:orders-changed', expect.any(Function));
  const calls = vi.mocked(fetch).mock.calls.length;
  await act(async () => { window.dispatchEvent(new Event('twiggy:orders-changed')); channel.dispatchEvent(new MessageEvent('message')); });
  expect(fetch).toHaveBeenCalledTimes(calls);
});
it('orders the same quantities again through the shared cart', async () => {
  serverCart = { ...cart, items: [], restaurant: null, total: 0 }; detail = { ...order, status: 'DELIVERED', can_cancel: false, items: [{ ...order.items[0], quantity: 3 }] };
  await mount(<OrderDetail id="O1" />); fireEvent.click(await screen.findByRole('button', { name: 'Order again' }));
  await waitFor(() => expect(nav.push).toHaveBeenCalledWith('/cart'));
  expect(fetch).toHaveBeenCalledWith('/api/cart/items', expect.objectContaining({ method: 'POST', body: JSON.stringify({ dish_id: 'D0001', quantity: 3 }) }));
});
it('asks before replacing another restaurant cart and names dishes that cannot be added', async () => {
  serverCart = { ...cart, restaurant: { ...cart.restaurant!, id: 'R2', name: 'Another kitchen' }, items: [{ ...cart.items[0], dish: { ...cart.items[0].dish, id: 'D9999', restaurant_id: 'R2' } }] };
  detail = { ...order, status: 'DELIVERED', can_cancel: false }; unavailable = 'D0001';
  await mount(<OrderDetail id="O1" />);
  fireEvent.click(await screen.findByRole('button', { name: 'Order again' }));
  let dialog = await screen.findByRole('dialog');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Keep cart' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull()); expect(vi.mocked(fetch).mock.calls.some(([url, init]) => String(url).startsWith('/api/cart/items') && JSON.parse(init?.body as string).replace_cart)).toBe(false);
  await waitFor(() => expect((screen.getByRole('button', { name: 'Order again' }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole('button', { name: 'Order again' }));
  dialog = await screen.findByRole('dialog'); fireEvent.click(within(dialog).getByRole('button', { name: 'Replace cart' }));
  expect(await screen.findByText(/Mysore Masala Dosa.*couldn’t be added/)).toBeTruthy();
  expect(fetch).toHaveBeenCalledWith('/api/cart/items', expect.objectContaining({ body: JSON.stringify({ dish_id: 'D0001', quantity: 1, replace_cart: true }) }));
});
it('replaces another restaurant cart only after approval and then adds the remaining dishes', async () => {
  serverCart = { ...cart, restaurant: { ...cart.restaurant!, id: 'R2', name: 'Another kitchen' }, items: [{ ...cart.items[0], dish: { ...cart.items[0].dish, id: 'D9999', restaurant_id: 'R2' } }] };
  detail = { ...order, status: 'DELIVERED', can_cancel: false, items: [...order.items, { ...order.items[0], dish_id: 'D0002', name: 'Idli', quantity: 2 }] };
  await mount(<OrderDetail id="O1" />);
  fireEvent.click(await screen.findByRole('button', { name: 'Order again' }));
  const dialog = await screen.findByRole('dialog'); fireEvent.click(within(dialog).getByRole('button', { name: 'Replace cart' }));
  await waitFor(() => expect(nav.push).toHaveBeenCalledWith('/cart')); expect(screen.queryByRole('dialog')).toBeNull();
  const writes = vi.mocked(fetch).mock.calls.filter(([url]) => String(url).startsWith('/api/cart/items')).map(([, init]) => JSON.parse(init!.body as string));
  expect(writes).toEqual([{ dish_id: 'D0001', quantity: 1 }, { dish_id: 'D0001', quantity: 1, replace_cart: true }, { dish_id: 'D0002', quantity: 2 }]);
});
it.each([403, 404])('uses the same helpful not-found state for HTTP %s', async status => {
  const original = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (url, init) => url === '/api/orders/O1' ? Response.json({ error: { code: 'NOT_FOUND', message: 'Not found' } }, { status }) : original(url, init));
  await mount(<OrderDetail id="O1" />); expect(await screen.findByText('We couldn’t find that order')).toBeTruthy();
  expect(screen.getByRole('link', { name: 'View your orders' }).getAttribute('href')).toBe('/orders'); expect(Events.instances).toHaveLength(0);
});
it.each([{ path: '/cart', page: <Cart /> }, { path: '/orders/O1', page: <OrderDetail id="O1" /> }])('returns a signed-out visitor to $path after sign in', async ({ path, page }) => {
  vi.mocked(fetch).mockResolvedValue(new Response('', { status: 401 }));
  render(<StoreProvider>{page}</StoreProvider>);
  await waitFor(() => expect(nav.replace).toHaveBeenCalledWith(`/signin?next=${encodeURIComponent(path)}`));
});
it('shows a recoverable cart load error', async () => {
  const original = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (url, init) => url === '/api/cart' ? new Response('', { status: 503 }) : original(url, init));
  render(<StoreProvider><Cart /></StoreProvider>);
  expect(await screen.findByText('Couldn’t load your cart. Try again.')).toBeTruthy();
  vi.mocked(fetch).mockImplementation(original); fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByRole('button', { name: /^Review order · ₹/ })).toBeTruthy();
});
it('does not discard a bill just because an unchanged cart was refreshed', async () => {
  await mount(); await review(); await act(async () => window.dispatchEvent(new Event('focus')));
  expect(screen.getByRole('region', { name: 'Review your order' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: /^Place order · ₹/ })); await waitFor(() => expect(posts()).toHaveLength(1));
});
it('shows the saved profile limits even when no extra order limits are present', async () => {
  serverCart = { ...cart, rules: { diets: [], allergens: [], max_total: null } }; await mount();
  expect(await screen.findByText('Checked for: vegetarian, no peanuts')).toBeTruthy();
});
it('returns to sign in when the cart session expires after the profile loaded', async () => {
  const original = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (url, init) => url === '/api/cart' ? new Response('', { status: 401 }) : original(url, init));
  render(<StoreProvider><Cart /></StoreProvider>);
  await waitFor(() => expect(nav.replace).toHaveBeenCalledWith('/signin?next=%2Fcart'));
});
it('keeps quantity changes queued when another change is requested during a pending write', async () => {
  let finish!: (response: Response) => void;
  let writes = 0;
  const original = vi.mocked(fetch).getMockImplementation()!;
  serverCart = { ...cart, items: [], restaurant: null, total: 0 };
  vi.mocked(fetch).mockImplementation(async (url, init) => {
    if (String(url).startsWith('/api/cart/items') && ++writes === 1) return new Promise(resolve => { finish = resolve; });
    return original(url, init);
  });
  const { result } = renderHook(() => useStore(), { wrapper: StoreProvider });
  await waitFor(() => expect(result.current.cart).toEqual(serverCart));
  let first!: Promise<CartOut>, second!: Promise<CartOut>;
  act(() => { first = result.current.setQuantity('D0001', 1); }); await waitFor(() => expect(writes).toBe(1));
  act(() => { second = result.current.setQuantity('D0001', 2); });
  await act(async () => { finish(Response.json(cart)); await first; await second; });
  expect(fetch).toHaveBeenCalledWith('/api/cart/items/D0001', expect.objectContaining({ method: 'PATCH', body: '{"quantity":2}' }));
});

it('shows one reviewed bill, keeps items visible and moves focus back', async () => {
  await mount(); await review();
  const bill = screen.getByRole('region', { name: 'Review your order' });
  expect(screen.getAllByRole('region', { name: 'Review your order' })).toHaveLength(1);
  expect(within(bill).getByText('To pay').parentElement?.querySelector('dd')?.textContent).toBe('₹343');
  expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Review your order' }));
  expect(screen.getByRole('region', { name: 'Cart items' })).toBeTruthy();
  expect(screen.queryByRole('heading', { name: 'Delivery address' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Edit cart' }));
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: /^Review order · ₹/ })));
});
it('never lowers an existing cart quantity when ordering again', async () => {
  serverCart = { ...cart, items: [{ ...cart.items[0], quantity: 5, line_total: 1715 }], total: 1715 };
  await mount(<OrderDetail id="O1" />); fireEvent.click(await screen.findByRole('button', { name: 'Order again' }));
  await waitFor(() => expect(nav.push).toHaveBeenCalledWith('/cart'));
  const writes = vi.mocked(fetch).mock.calls.filter(([url]) => String(url).startsWith('/api/cart/items'));
  expect(writes.every(([, init]) => JSON.parse(init!.body as string).quantity >= 5)).toBe(true);
  expect(screen.getByTestId('total').textContent).toBe('1715');
});
it('uses the status as the page heading and India time in the order reference', async () => {
  detail = { ...order, status: 'PREPARING', placed_at: '2026-12-25T08:26:00Z' };
  await mount(<OrderDetail id="O1" />);
  expect(await screen.findByRole('heading', { level: 1, name: 'Your food is being prepared' })).toBeTruthy();
  expect(screen.getByText('Order O1')).toBeTruthy();
  expect(screen.getByText('25 Dec, 1:56 pm')).toBeTruthy();
  expect(screen.getByRole('link', { name: 'All orders' })).toBeTruthy();
  expect(screen.queryByRole('link', { name: 'View cart' })).toBeNull();
});

it('preserves a higher quantity saved since the order page loaded', async () => {
  detail = { ...order, items: [{ ...order.items[0], quantity: 3 }] };
  await mount(<OrderDetail id="O1" />);
  serverCart = { ...cart, items: [{ ...cart.items[0], quantity: 5, line_total: 1715 }], total: 1715 };
  fireEvent.click(await screen.findByRole('button', { name: 'Order again' }));
  await waitFor(() => expect(nav.push).toHaveBeenCalledWith('/cart'));
  expect(serverCart.items[0].quantity).toBe(5);
});

it('keeps server safety warnings visible while the bill replaces the summary', async () => {
  const warning = 'This dish does not satisfy all your diet rules.';
  serverCart = { ...cart, warnings: [warning] }; preview = { ...preview, warnings: [warning] };
  await mount(); expect(await screen.findByText('This dish doesn’t match your food preferences.')).toBeTruthy();
  await review(); expect(screen.getAllByText('This dish doesn’t match your food preferences.')).toHaveLength(1);
});
it('shows the server bill items when they differ from the previously loaded cart', async () => {
  preview = { ...preview, items: [{ ...cart.items[0], quantity: 2, line_total: 686 }], total: 686 };
  await mount(); await review();
  const items = screen.getByRole('region', { name: 'Cart items' });
  expect(within(items).getByRole('group', { name: 'Mysore Masala Dosa quantity' }).querySelector('output')?.textContent).toBe('2');
  const bill = screen.getByRole('region', { name: 'Review your order' });
  expect(within(bill).getByText('To pay').parentElement?.querySelector('dd')?.textContent).toBe('₹686');
  expect(screen.getByRole('button', { name: 'Place order · ₹686' })).toBeTruthy();
});
