// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { StrictMode, useState, type ReactNode } from 'react';
import { StoreProvider, useStore, safeNext } from '@/components/store';
import Shell from '@/components/shell';
import SignIn from '@/components/landing';
import { DEMO_ACCOUNT } from '@/core/demo-account';
import Settings from '@/components/settings';
import Orders from '@/components/orders';
import OrderDetail from '@/components/order-detail';
import { Price, QuantityStepper, Skeleton, VegMark } from '@/components/ui';
import { api } from '@/lib/chat-client';
import type { GenieEvent } from '@/genie/events';
import type { CartOut } from '@/core/schemas';
import { cart, profile, order } from './fixtures';

const navigation = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), query: new URLSearchParams(), pathname: '/' }));
vi.mock('next/navigation', () => ({ useRouter: () => navigation, usePathname: () => navigation.pathname, useSearchParams: () => navigation.query, redirect: (path: string) => { throw new Error(`Redirect: ${path}`); } }));
const emptyCart: CartOut = { ...cart, items: [], total: 0 };
let sendEvent: (event: GenieEvent) => void;
let serverCart: CartOut;
class Events extends EventTarget { close = vi.fn(); }
function wrapper({ children }: { children: ReactNode }) { return <StoreProvider>{children}</StoreProvider>; }
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; }
beforeEach(() => {
  navigation.query = new URLSearchParams(); navigation.pathname = '/';
  vi.clearAllMocks();
  serverCart = emptyCart;
  vi.stubGlobal('EventSource', Events);
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/me') return Response.json(profile);
    if (url === '/api/cart') return Response.json(serverCart);
    if (url === '/api/chat' && init?.method === 'POST') return new Response(new ReadableStream({ start(controller) { sendEvent = event => controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`)); } }));
    if (url === '/api/chat') return Response.json({ messages: [], options: [], question: null, preview: null, order: null, cart: serverCart });
    if (url === '/api/orders') return Response.json([]);
    if (url === '/api/tokens') return Response.json([]);
    return Response.json({ ok: true });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
async function store() {
  const view = renderHook(() => useStore(), { wrapper });
  await waitFor(() => expect(view.result.current.cart).toEqual(emptyCart));
  return view;
}
async function emit(...events: GenieEvent[]) { await act(async () => { events.forEach(event => sendEvent(event)); }); }
async function frame(children: ReactNode = <main id="main">Menu</main>) {
  const view = render(<StoreProvider><Shell>{children}</Shell></StoreProvider>);
  await screen.findByRole('link', { name: 'Account' });
  return view;
}
async function startTurn() {
  fireEvent.click(screen.getByRole('button', { name: 'Ask Genie' }));
  const input = await screen.findByLabelText('Message Genie');
  fireEvent.change(input, { target: { value: 'Dosa please' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
  await waitFor(() => expect(sendEvent).toBeTypeOf('function'));
}

describe('shared store', () => {
  it('treats a 401 as signed out and does not fetch a private cart', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: { code: 'UNAUTHENTICATED' } }, { status: 401 })));
    const { result } = renderHook(() => useStore(), { wrapper });
    await waitFor(() => expect(result.current.ready).toBe(true));
    expect(result.current.user).toBeNull(); expect(result.current.cart).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('clears private cart state when another tab announces sign out', async () => {
    class Channel extends EventTarget {
      static instances: Channel[] = [];
      close = vi.fn();
      postMessage = vi.fn();
      constructor(public name: string) { super(); Channel.instances.push(this); }
    }
    vi.stubGlobal('BroadcastChannel', Channel);
    const { result, unmount } = await store();
    act(() => result.current.setCart(cart));
    vi.mocked(fetch).mockResolvedValueOnce(new Response('', { status: 401 }));
    const identity = Channel.instances.find(channel => channel.name === 'twiggy:identity')!;
    await act(async () => { identity.dispatchEvent(new MessageEvent('message')); });
    expect(result.current.user).toBeNull(); expect(result.current.cart).toBeNull();
    unmount(); expect(identity.close).toHaveBeenCalled();
  });
  it('keeps a newer cart response when refreshes finish out of order', async () => {
    const { result } = await store();
    const older = deferred<Response>(), newer = deferred<Response>();
    vi.mocked(fetch).mockImplementationOnce(() => older.promise).mockImplementationOnce(() => newer.promise);
    let first!: Promise<void>, second!: Promise<void>;
    act(() => { first = result.current.refreshCart(); second = result.current.refreshCart(); });
    await act(async () => { newer.resolve(Response.json(cart)); await second; });
    await act(async () => { older.resolve(Response.json(emptyCart)); await first; });
    expect(result.current.cart).toEqual(cart);
  });
  it('keeps a cart event newer than an in-flight cart refresh', async () => {
    const { result } = await store(); const pending = deferred<Response>();
    vi.mocked(fetch).mockImplementationOnce(() => pending.promise);
    let refresh!: Promise<void>;
    act(() => { refresh = result.current.refreshCart(); });
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
    act(() => result.current.setCart(cart));
    await act(async () => { pending.resolve(Response.json(emptyCart)); await refresh; });
    expect(result.current.cart).toEqual(cart);
  });
  it('ignores a late user reply after a newer profile has loaded', async () => {
    const { result } = await store(); const pending = deferred<Response>();
    const original = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementationOnce(() => pending.promise);
    let older!: Promise<void>;
    act(() => { older = result.current.refreshUser(); });
    vi.mocked(fetch).mockImplementation(async (url, init) => url === '/api/me' ? Response.json({ ...profile, userId: 'new-profile', name: 'New profile' }) : original(url, init));
    await act(async () => result.current.refreshUser());
    await act(async () => { pending.resolve(Response.json(profile)); await older; });
    expect(result.current.user?.userId).toBe('new-profile');
  });
  it('serializes additions, updates and removal, choosing endpoints after the previous reply', async () => {
    const { result } = await store(); const addition = deferred<Response>();
    const updated = { ...cart, items: [{ ...cart.items[0], quantity: 2, line_total: 686 }], total: 686 };
    vi.mocked(fetch).mockClear().mockResolvedValueOnce(Response.json(emptyCart)).mockImplementationOnce(() => addition.promise).mockResolvedValueOnce(Response.json(updated)).mockResolvedValueOnce(Response.json(emptyCart));
    let add!: Promise<CartOut>, update!: Promise<CartOut>, remove!: Promise<CartOut>;
    act(() => { add = result.current.setQuantity('D0001', 1, { replaceCart: true }); update = result.current.setQuantity('D0001', 2); remove = result.current.setQuantity('D0001', 0); });
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(fetch).toHaveBeenNthCalledWith(1, '/api/cart', expect.anything());
    expect(fetch).toHaveBeenNthCalledWith(2, '/api/cart/items', expect.objectContaining({ method: 'POST', body: JSON.stringify({ dish_id: 'D0001', quantity: 1, replace_cart: true }) }));
    await act(async () => { addition.resolve(Response.json(cart)); expect(await add).toEqual(cart); expect(await update).toEqual(updated); expect(await remove).toEqual(emptyCart); });
    expect(fetch).toHaveBeenNthCalledWith(3, '/api/cart/items/D0001', expect.objectContaining({ method: 'PATCH', body: '{"quantity":2}' }));
    expect(fetch).toHaveBeenNthCalledWith(4, '/api/cart/items/D0001', expect.objectContaining({ method: 'PATCH', body: '{"quantity":0}' }));
    expect(result.current.cart).toEqual(emptyCart);
  });
  it('settles an add before refreshing and choosing PATCH for the next quantity', async () => {
    const { result } = await store();
    const addition = deferred<Response>();
    const original = vi.mocked(fetch).getMockImplementation()!;
    const methods: string[] = [];
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (String(url).startsWith('/api/cart/items')) {
        methods.push(init!.method!);
        if (methods.length === 1) return addition.promise;
        const quantity = init?.method === 'POST' ? serverCart.items[0].quantity + 2 : 2;
        serverCart = { ...cart, items: [{ ...cart.items[0], quantity, line_total: quantity * 343 }], total: quantity * 343 };
        return Response.json(serverCart);
      }
      return original(url, init);
    });
    let add!: Promise<CartOut>, refresh!: Promise<void>, update!: Promise<CartOut>;
    act(() => { add = result.current.setQuantity('D0001', 1); });
    await waitFor(() => expect(methods).toEqual(['POST']));
    act(() => { refresh = result.current.refreshCart(); update = result.current.setQuantity('D0001', 2); });
    await act(async () => { serverCart = cart; addition.resolve(Response.json(cart)); await Promise.all([add, refresh, update]); });
    expect(methods).toEqual(['POST', 'PATCH']);
    expect(result.current.cart?.items[0].quantity).toBe(2);
  });
  it('ignores a refresh reply arriving after a newer quantity write', async () => {
    const { result } = await store(); const pending = deferred<Response>();
    const updated = { ...cart, items: [{ ...cart.items[0], quantity: 2, line_total: 686 }], total: 686 };
    vi.mocked(fetch).mockImplementationOnce(() => pending.promise).mockResolvedValueOnce(Response.json(emptyCart)).mockResolvedValueOnce(Response.json(updated));
    let refresh!: Promise<void>;
    act(() => { refresh = result.current.refreshCart(); });
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
    await act(async () => { await result.current.setQuantity('D0001', 2); });
    await act(async () => { pending.resolve(Response.json(emptyCart)); await refresh; });
    expect(result.current.cart).toEqual(updated);
  });
  it('passes the server error code on and keeps the queue usable after rejection', async () => {
    const { result } = await store();
    vi.mocked(fetch).mockResolvedValueOnce(Response.json(emptyCart)).mockResolvedValueOnce(Response.json({ error: { code: 'CART_HAS_OTHER_RESTAURANT', message: 'Replace your cart?' } }, { status: 409 })).mockResolvedValueOnce(Response.json(emptyCart)).mockResolvedValueOnce(Response.json(cart));
    await act(async () => {
      await expect(result.current.setQuantity('D0001', 1)).rejects.toMatchObject({ code: 'CART_HAS_OTHER_RESTAURANT', status: 409 });
      await result.current.setQuantity('D0001', 1, { replaceCart: true });
    });
    expect(result.current.cart).toEqual(cart);
  });
  it('loads the server cart before choosing an endpoint when the initial cart is still pending', async () => {
    const initial = deferred<Response>();
    const original = vi.mocked(fetch).getMockImplementation()!;
    let reads = 0;
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (url === '/api/cart') return ++reads === 1 ? initial.promise : Response.json(cart);
      if (url === '/api/cart/items/D0001') return Response.json(cart);
      return original(url, init);
    });
    const { result } = renderHook(() => useStore(), { wrapper });
    await waitFor(() => expect(result.current.ready).toBe(true));
    await act(async () => result.current.setQuantity('D0001', 2));
    expect(fetch).toHaveBeenCalledWith('/api/cart/items/D0001', expect.objectContaining({ method: 'PATCH', body: '{"quantity":2}' }));
    await act(async () => initial.resolve(Response.json(emptyCart)));
    expect(result.current.cart).toEqual(cart);
  });
  it('does not let a late mutation overwrite a newer streamed cart', async () => {
    const { result } = await store(); const pending = deferred<Response>();
    vi.mocked(fetch).mockResolvedValueOnce(Response.json(emptyCart)).mockImplementationOnce(() => pending.promise);
    let change!: Promise<CartOut>;
    act(() => { change = result.current.setQuantity('D0001', 1); });
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(4));
    const newer = { ...cart, total: 686 };
    act(() => result.current.setCart(newer));
    await act(async () => { pending.resolve(Response.json(cart)); await change; });
    expect(result.current.cart).toEqual(newer);
  });
  it('removes through PATCH even if the item is absent locally', async () => {
    const { result } = await store();
    vi.mocked(fetch).mockResolvedValueOnce(Response.json(emptyCart));
    await act(async () => result.current.setQuantity('dish/with space', 0));
    expect(fetch).toHaveBeenCalledWith('/api/cart/items/dish%2Fwith%20space', expect.objectContaining({ method: 'PATCH', body: '{"quantity":0}' }));
  });
  it('invalidates old cart reads when the profile switches', async () => {
    const { result } = await store(); const pending = deferred<Response>();
    const original = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementationOnce(() => pending.promise);
    let old!: Promise<void>;
    act(() => { old = result.current.refreshCart(); });
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
    vi.mocked(fetch).mockImplementation(async (url, init) => url === '/api/me' ? Response.json({ ...profile, userId: 'different' }) : original(url, init));
    await act(async () => result.current.refreshUser());
    expect(result.current.cart).toEqual(emptyCart);
    await act(async () => { pending.resolve(Response.json(cart)); await old; });
    expect(result.current.cart).toEqual(emptyCart);
  });
});

describe('Genie in the page frame', () => {
  it('preserves a prompt opened before the initial account read finishes', async () => {
    const account = deferred<Response>(); const original = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (url, init) => url === '/api/me' ? account.promise : original(url, init));
    function Prompt() { const { openGenie } = useStore(); return <button onClick={() => openGenie('Early craving')}>Help choose</button>; }
    render(<StoreProvider><Shell><Prompt /></Shell></StoreProvider>);
    fireEvent.click(screen.getByRole('button', { name: 'Help choose' }));
    await act(async () => account.resolve(Response.json(profile)));
    expect((screen.getByLabelText('Message Genie') as HTMLTextAreaElement).value).toBe('Early craving');
  });
  it('restores saved conversation after development StrictMode effect cleanup', async () => {
    navigation.query = new URLSearchParams('genie=1');
    const original = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (url, init) => url === '/api/chat' && !init?.method ? Response.json({ messages: [{ role: 'user', text: 'Saved dinner' }], options: [], preview: null, cart: emptyCart, order: null }) : original(url, init));
    render(<StrictMode><StoreProvider><Shell><main id="main">Menu</main></Shell></StoreProvider></StrictMode>);
    expect(await screen.findByText('Saved dinner')).toBeTruthy();
  });
  it('loads saved chat on first open only; navigation, draft and a hidden streaming reply survive', async () => {
    function Pages() { const [page, setPage] = useState('Home'); return <Shell><main id="main"><h1>{page}</h1><button onClick={() => setPage('Restaurant')}>Go to restaurant</button></main></Shell>; }
    await act(async () => { render(<StoreProvider><Pages /></StoreProvider>); });
    expect(vi.mocked(fetch).mock.calls.some(([url]) => url === '/api/chat')).toBe(false);
    await startTurn(); await emit({ type: 'text', text: 'First sentence.' });
    fireEvent.click(screen.getByRole('button', { name: 'Close Genie' }));
    fireEvent.click(screen.getByRole('button', { name: 'Go to restaurant' }));
    await emit({ type: 'text', text: 'Reply completed while closed.' }, { type: 'done' });
    fireEvent.click(screen.getByRole('button', { name: 'Ask Genie' }));
    expect(screen.getByText('First sentence.')).toBeTruthy(); expect(screen.getByText('Reply completed while closed.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Message Genie'), { target: { value: 'My unsent draft' } });
    fireEvent.click(screen.getByRole('button', { name: 'Close Genie' }));
    fireEvent.click(screen.getByRole('button', { name: 'Go to restaurant' }));
    fireEvent.click(screen.getByRole('button', { name: 'Ask Genie' }));
    expect((screen.getByLabelText('Message Genie') as HTMLTextAreaElement).value).toBe('My unsent draft');
    expect(vi.mocked(fetch).mock.calls.filter(([url, init]) => url === '/api/chat' && !init?.method)).toHaveLength(1);
  });
  it('openGenie fills the composer without sending, even after a previous prompt was edited', async () => {
    function Prompt() { const { openGenie } = useStore(); return <button onClick={() => openGenie('Something spicy')}>Help choose</button>; }
    await frame(<Prompt />);
    fireEvent.click(screen.getByRole('button', { name: 'Help choose' }));
    expect((await screen.findByLabelText('Message Genie') as HTMLTextAreaElement).value).toBe('Something spicy');
    fireEvent.change(screen.getByLabelText('Message Genie'), { target: { value: 'Edited draft' } });
    fireEvent.click(screen.getByRole('button', { name: 'Help choose' }));
    expect((screen.getByLabelText('Message Genie') as HTMLTextAreaElement).value).toBe('Something spicy');
    expect(vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
  });
  it('cart and preview events update the page store and order events refresh it', async () => {
    function ReadCart() { const { cart } = useStore(); return <output data-testid="cart-total">{cart?.total}</output>; }
    await frame(<ReadCart />); await startTurn();
    await emit({ type: 'cart', cart }); expect(screen.getByTestId('cart-total').textContent).toBe('343');
    const preview = { ...cart, total: 686, address: 'MG Road', confirmation_id: 'private', expires_at: new Date(Date.now() + 600_000).toISOString(), needs_acknowledgement: false, reasons: [] };
    await emit({ type: 'preview', bill: 'bill', stage: 'first', preview }); expect(screen.getByTestId('cart-total').textContent).toBe('686');
    serverCart = emptyCart;
    await emit({ type: 'order', order }, { type: 'done' });
    await waitFor(() => expect(screen.getByTestId('cart-total').textContent).toBe('0'));
    expect(screen.queryByRole('link', { name: /View cart,/ })).toBeNull();
    expect(screen.queryByRole('complementary', { name: 'Live cart' })).toBeNull();
  });
  it.each([false, true])('refreshes Genie orders and preserves a newer cart (cart read fails: %s)', async fails => {
    function ReadCart() { return <output data-testid="cart-total">{useStore().cart?.total ?? 'unavailable'}</output>; }
    class Channel extends EventTarget {
      static instances: Channel[] = [];
      postMessage = vi.fn(); close = vi.fn();
      constructor(public name: string) { super(); Channel.instances.push(this); }
    }
    vi.stubGlobal('BroadcastChannel', Channel);
    let orders: typeof order[] = [];
    const original = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (url, init) => url === '/api/orders' ? Response.json(orders) : original(url, init));
    await frame(<><Orders /><ReadCart /></>); await screen.findByText('No orders yet'); await startTurn();
    const preview = { ...cart, address: 'MG Road', confirmation_id: 'private', expires_at: new Date(Date.now() + 600_000).toISOString(), needs_acknowledgement: false, reasons: [] };
    await emit({ type: 'preview', bill: 'bill', stage: 'first', preview }, { type: 'done' });
    fireEvent.click(screen.getByRole('button', { name: /Place order · ₹/ }));
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.filter(([url, init]) => url === '/api/chat' && init?.method === 'POST')).toHaveLength(2));
    const pending = deferred<Response>(); orders = [order]; serverCart = { ...cart, items: [{ ...cart.items[0], quantity: 2, line_total: 686 }], total: 686 };
    vi.mocked(fetch).mockImplementation(async (url, init) => url === '/api/cart' ? pending.promise : url === '/api/orders' ? Response.json(orders) : original(url, init));
    await emit({ type: 'order', order }, { type: 'done' });
    // The old preview stays visible until the authoritative cart response arrives.
    expect(screen.getByTestId('cart-total').textContent).toBe('343');
    expect(screen.queryByText('No orders yet')).toBeNull();
    const channel = Channel.instances.find(c => c.name === 'twiggy:orders' && c.postMessage.mock.calls.length)!;
    expect(channel.postMessage).toHaveBeenCalledWith(null); expect(channel.close).toHaveBeenCalled();
    await act(async () => pending.resolve(fails ? new Response('', { status: 503 }) : Response.json(serverCart)));
    expect(screen.getByTestId('cart-total').textContent).toBe(fails ? 'unavailable' : '686');
  });
  it('updates an open detail page when Genie cancels that order', async () => {
    let current = order;
    const original = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (url, init) => url === '/api/orders/O1' ? Response.json(current) : original(url, init));
    await frame(<OrderDetail id="O1" />);
    await screen.findByRole('heading', { name: 'Your order has been placed' }); await startTurn();
    current = { ...order, status: 'CANCELLED', can_cancel: false };
    await emit({ type: 'order', order: current }, { type: 'done' });
    expect(screen.getByRole('heading', { level: 1, name: 'Your order was cancelled' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Cancel order' })).toBeNull();
  });
  it('shows the signed-out explanation without loading a private conversation', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 401 })));
    await act(async () => { render(<StoreProvider><Shell><main id="main">Menu</main></Shell></StoreProvider>); });
    fireEvent.click(screen.getByRole('button', { name: 'Ask Genie' }));
    expect(await screen.findByText(/Sign in to ask Genie/)).toBeTruthy();
    expect(screen.queryByLabelText('Message Genie')).toBeNull();
    expect(vi.mocked(fetch).mock.calls.some(([url]) => url === '/api/chat')).toBe(false);
  });
  it('closes the phone panel when following Sign in, keeping the menu return path', async () => {
    navigation.pathname = '/restaurants/R1';
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 401 })));
    await act(async () => { render(<StoreProvider><Shell><main id="main">Menu</main></Shell></StoreProvider>); });
    fireEvent.click(screen.getByRole('button', { name: 'Ask Genie' }));
    const panel = screen.getByRole('complementary', { name: 'Genie' });
    const link = panel.querySelector('a')!;
    expect(link.getAttribute('href')).toBe('/signin?next=%2Frestaurants%2FR1');
    link.addEventListener('click', event => event.preventDefault());
    fireEvent.click(link);
    expect(screen.queryByRole('complementary', { name: 'Genie' })).toBeNull();
  });
  it('clears private cart and chat on sign out, then on a new sign in and profile switch', async () => {
    await frame(); await startTurn(); await emit({ type: 'text', text: 'Private old conversation' }, { type: 'cart', cart }, { type: 'done' });
    const original = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (url, init) => url === '/api/me' ? new Response('', { status: 401 }) : original(url, init));
    await act(async () => { await api('/api/auth/logout', { method: 'POST' }); });
    expect(screen.queryByText('Private old conversation')).toBeNull(); expect(screen.queryByLabelText('Message Genie')).toBeNull();
    vi.mocked(fetch).mockImplementation(original);
    await act(async () => { await api('/api/auth/login', { method: 'POST', body: '{}' }); });
    expect(screen.queryByText('Private old conversation')).toBeNull();
    await startTurn(); await emit({ type: 'text', text: 'Second private conversation' }, { type: 'done' });
    vi.mocked(fetch).mockImplementation(async (url, init) => url === '/api/me' ? Response.json({ ...profile, diet: 'jain' }) : original(url, init));
    await act(async () => { await api('/api/me', { method: 'PATCH', body: '{"diet":"jain"}' }); });
    expect(screen.queryByText('Second private conversation')).toBeNull();
  });
  it('opens for ?genie=1 and sends header searches to the home page', async () => {
    navigation.query = new URLSearchParams('genie=1'); await frame();
    expect(await screen.findByLabelText('Message Genie')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Search food or restaurants'), { target: { value: 'dosa & rice' } });
    fireEvent.submit(screen.getByRole('search'));
    expect(navigation.push).toHaveBeenCalledWith('/?q=dosa%20%26%20rice');
  });
  it('traps phone keyboard focus, closes with Escape, and restores the opener', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    await frame(); const opener = screen.getByRole('button', { name: 'Ask Genie' }); opener.focus(); fireEvent.click(opener);
    const close = screen.getByRole('button', { name: 'Close Genie' }); expect(document.activeElement).toBe(close);
    fireEvent.keyDown(close, { key: 'Tab', shiftKey: true }); expect(document.activeElement).toBe((screen.getByRole('button', { name: 'Send message' }) as HTMLButtonElement).disabled ? screen.getByLabelText('Message Genie') : screen.getByRole('button', { name: 'Send message' }));
    fireEvent.keyDown(screen.getByRole('complementary', { name: 'Genie' }), { key: 'Escape' }); expect(document.activeElement).toBe(opener); expect(document.body.style.overflow).toBe('');
  });
});

describe('sign-in return paths', () => {
  it.each(['/restaurants/R1', '/?q=dosa', '/orders#O1', '/cart'])('accepts local path %s', path => expect(safeNext(path)).toBe(path));
  it.each([undefined, '', '//host/cart', '/\\host', '\\host', 'https://host/cart', 'javascript:alert(1)', '%2f%2fhost', '/%2fhost', '/%5chost', '/%255chost', '/%252fhost', '/\nhost', '/ /host'])('rejects unsafe path %s', path => expect(safeNext(path)).toBe('/'));
  it.each(['/restaurants/R1', '//host/cart', '/%2fhost', 'https://host'])('uses the checked next path after successful sign in: %s', async next => {
    await act(async () => { render(<StoreProvider><SignIn next={next} /></StoreProvider>); });
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'person@example.com' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'account-password' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(navigation.push).toHaveBeenCalledWith(safeNext(next)));
  });
  it('redirects legacy sign-in and chat links, allowing the mock only in development', async () => {
    const { default: Home } = await import('@/app/page');
    const { default: ChatPage } = await import('@/app/chat/page');
    await expect(Home({ searchParams: Promise.resolve({ signin: '1' }) })).rejects.toThrow('Redirect: /signin');
    vi.stubEnv('NODE_ENV', 'production');
    await expect(ChatPage({ searchParams: Promise.resolve({ mock: '1' }) })).rejects.toThrow('Redirect: /?genie=1');
    vi.stubEnv('NODE_ENV', 'development');
    await expect(ChatPage({ searchParams: Promise.resolve({ mock: '1' }) })).rejects.toThrow('Redirect: /?genie=1&mock=1');
  });
});

it.each([{ name: 'signin', page: <SignIn demoAccount={DEMO_ACCOUNT} /> }, { name: 'settings', page: <Settings /> }, { name: 'orders', page: <Orders /> }])('keeps demo wording confined to the sign-in credentials box: $name', async ({ name, page }) => {
  const { container } = await frame(page);
  const demoBox = name === 'signin' ? screen.getByRole('region', { name: 'Just looking around? Use the demo account.' }) : null;
  const outsideBox = () => { const copy = container.cloneNode(true) as HTMLElement; copy.querySelector('[aria-label="Just looking around? Use the demo account."]')?.remove(); return copy.textContent; };
  expect(outsideBox()).not.toMatch(/demo/i);
  if (demoBox) expect(demoBox.textContent).toContain('demo@twiggy.example');
  for (const input of container.querySelectorAll('input')) expect(input.value).not.toMatch(/demo/i);
  expect(screen.getByRole('contentinfo').textContent).toContain('Preview release. Payments and deliveries are simulated.');
  fireEvent.click(screen.getByRole('button', { name: 'Ask Genie' }));
  expect(outsideBox()).not.toMatch(/demo/i);
});
it('shares accessible veg marks, server prices, skeletons and quantity controls', () => {
  const change = vi.fn(); render(<><VegMark /><VegMark type="egg" /><VegMark type="nonveg" /><Price value={343} /><Skeleton /><QuantityStepper quantity={1} onChange={change} /></>);
  expect(screen.getByRole('img', { name: 'Vegetarian' })).toBeTruthy(); expect(screen.getByRole('img', { name: 'Contains egg' })).toBeTruthy(); expect(screen.getByRole('img', { name: 'Non-vegetarian' })).toBeTruthy();
  expect(screen.getByText('₹343')).toBeTruthy(); fireEvent.click(screen.getByRole('button', { name: 'Decrease Quantity' })); expect(change).toHaveBeenCalledWith(0);
});
it('shows a ready-made profile name without the old release label', async () => {
  const original = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (url, init) => url === '/api/me' ? Response.json({ ...profile, name: 'Vegetarian demo' }) : original(url, init));
  await frame(<Settings />);
  expect((await screen.findByLabelText('Name') as HTMLInputElement).value).toBe('Vegetarian');
  expect(screen.queryByDisplayValue('Vegetarian demo')).toBeNull();
});


it('highlights the mobile Genie item only while its panel is open', async () => {
  await frame();
  const genie = screen.getByRole('button', { name: 'Genie' });
  expect(genie.getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(genie);
  expect(genie.getAttribute('aria-expanded')).toBe('true');
  const close = screen.getByRole('button', { name: 'Close Genie' });
  expect(close.textContent).not.toContain('Close');
  expect(close.querySelector('svg')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'New chat' })).toBeTruthy();
  fireEvent.click(close);
  expect(genie.getAttribute('aria-expanded')).toBe('false');
});

it('keeps voice controls in a closed disclosure and shows the count starting at 400 characters', async () => {
  vi.stubGlobal('SpeechRecognition', class {});
  vi.stubGlobal('SpeechSynthesisUtterance', class {});
  vi.stubGlobal('speechSynthesis', { cancel: vi.fn(), speak: vi.fn() });
  await frame();
  fireEvent.click(screen.getByRole('button', { name: 'Ask Genie' }));
  const input = await screen.findByLabelText('Message Genie');
  const disclosure = screen.getByText('Voice settings').closest('details')!;
  expect(disclosure).toBeTruthy();
  expect(disclosure.open).toBe(false);
  expect(screen.getByLabelText('Voice language').closest('details')).toBe(disclosure);
  expect(screen.getByLabelText('Read replies aloud').closest('details')).toBe(disclosure);
  expect(screen.getByRole('button', { name: 'Start microphone' })).toBeTruthy();
  expect(screen.queryByText(/0\/500|Enter to send/)).toBeNull();
  fireEvent.click(screen.getByText('Voice settings'));
  expect(disclosure.open).toBe(true);
  fireEvent.change(screen.getByLabelText('Voice language'), { target: { value: 'hi-IN' } });
  fireEvent.click(screen.getByLabelText('Read replies aloud'));
  fireEvent.click(screen.getByText('Voice settings'));
  fireEvent.click(screen.getByText('Voice settings'));
  expect((screen.getByLabelText('Voice language') as HTMLSelectElement).value).toBe('hi-IN');
  expect((screen.getByLabelText('Read replies aloud') as HTMLInputElement).checked).toBe(true);
  fireEvent.change(input, { target: { value: 'a'.repeat(399) } });
  expect(screen.queryByText(/399\/500/)).toBeNull();
  fireEvent.change(input, { target: { value: 'a'.repeat(400) } });
  expect(screen.getByText('400/500')).toBeTruthy();
  expect(screen.queryByText(/Enter to send/)).toBeNull();
});
