// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { StoreProvider, useStore } from '@/components/store';
import Settings from '@/components/settings';
import Orders from '@/components/orders';
import OrderProgress from '@/components/order-progress';
import { cart, order, profile } from './fixtures';
const navigation = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => navigation, usePathname: () => '/account', redirect: (path: string) => { throw new Error(`Redirect: ${path}`); } }));
class Events extends EventTarget {
  static instances: Events[] = [];
  onmessage: ((event: { data: string }) => void) | null = null;
  close = vi.fn(); constructor() { super(); Events.instances.push(this); }
}
class Channel extends EventTarget {
  static instances: Channel[] = [];
  close = vi.fn(); postMessage = vi.fn();
  constructor(public name: string) { super(); Channel.instances.push(this); }
}
let savedProfile = profile;
beforeEach(() => {
  vi.clearAllMocks(); Events.instances = []; Channel.instances = []; savedProfile = profile; vi.stubGlobal('EventSource', Events); vi.stubGlobal('BroadcastChannel', Channel);
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/me' && init?.method === 'PATCH') { savedProfile = { ...profile, name: JSON.parse(init.body as string).name }; return Response.json(savedProfile); }
    if (url === '/api/me') return Response.json(savedProfile);
    if (url === '/api/cart') return Response.json(cart);
    if (url === '/api/tokens') return Response.json([]);
    if (url === '/api/orders') return Response.json([{ ...order, id: 'old', status: 'DELIVERED', can_cancel: false }, { ...order, id: 'current', status: 'PREPARING', can_cancel: false }]);
    return Response.json({ ok: true });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
it('saves account changes and refreshes the store user', async () => {
  function User() { return <output data-testid="user-name">{useStore().user?.name}</output>; }
  render(<StoreProvider><Settings /><User /></StoreProvider>);
  expect(await screen.findByRole('heading', { name: 'Account' })).toBeTruthy();
  expect(await screen.findByRole('region', { name: 'Food preferences' })).toBeTruthy();
  fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Ash' } }); fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  expect(await screen.findByText('Changes saved')).toBeTruthy(); expect(screen.getByTestId('user-name').textContent).toBe('Ash');
});
it('redirects the old settings path to account', async () => {
  const { default: Page } = await import('@/app/settings/page'); expect(() => Page()).toThrow('Redirect: /account');
});
it('puts current orders before past cards and tracks only current orders', async () => {
  const { container, unmount } = render(<StoreProvider><Orders /></StoreProvider>);
  await screen.findByRole('heading', { name: 'Your food is being prepared' });
  const current = screen.getByRole('region', { name: 'Current orders' }); const past = screen.getByRole('region', { name: 'Past orders' });
  expect(current.compareDocumentPosition(past) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(within(current).getByRole('list', { name: 'Order progress' }).children).toHaveLength(5);
  expect(within(current).getByText('On the way')).toBeTruthy(); expect(within(past).getByRole('article', { name: 'Order old' })).toBeTruthy();
  expect(past.querySelector('a')?.getAttribute('href')).toBe('/orders/old');
  await waitFor(() => expect(Events.instances).toHaveLength(1)); expect(container.textContent).not.toMatch(/demo/i);
  unmount(); expect(Events.instances[0].close).toHaveBeenCalled();
});
it('has a helpful empty orders state', async () => {
  const original = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (url, init) => url === '/api/orders' ? Response.json([]) : original(url, init));
  render(<StoreProvider><Orders /></StoreProvider>);
  expect(await screen.findByText('No orders yet')).toBeTruthy(); expect(screen.getByRole('link', { name: 'Browse restaurants' }).getAttribute('href')).toBe('/');
});
it.each(['Genie', 'other tab'])('reloads empty orders on a %s change and cleans up subscriptions', async source => {
  const original = vi.mocked(fetch).getMockImplementation()!;
  let orders: typeof order[] = [];
  vi.mocked(fetch).mockImplementation(async (url, init) => url === '/api/orders' ? Response.json(orders) : original(url, init));
  const view = render(<StoreProvider><Orders /></StoreProvider>);
  await screen.findByText('No orders yet'); orders = [order];
  await act(async () => {
    if (source === 'Genie') window.dispatchEvent(new Event('twiggy:orders-changed'));
    else Channel.instances.find(c => c.name === 'twiggy:orders')?.dispatchEvent(new MessageEvent('message'));
  });
  expect(await screen.findByRole('article', { name: 'Order O1' })).toBeTruthy();
  const channel = Channel.instances.find(c => c.name === 'twiggy:orders')!;
  const remove = vi.spyOn(channel, 'removeEventListener');
  const removeWindow = vi.spyOn(window, 'removeEventListener');
  view.unmount(); expect(channel.close).toHaveBeenCalledOnce();
  expect(remove).toHaveBeenCalledWith('message', expect.any(Function));
  expect(removeWindow).toHaveBeenCalledWith('twiggy:orders-changed', expect.any(Function));
  const calls = vi.mocked(fetch).mock.calls.length;
  await act(async () => { window.dispatchEvent(new Event('twiggy:orders-changed')); channel.dispatchEvent(new MessageEvent('message')); });
  expect(fetch).toHaveBeenCalledTimes(calls);
});
it('keeps cards tracking during reloads and ignores an older list reply', async () => {
  const original = vi.mocked(fetch).getMockImplementation()!;
  const finishes: ((response: Response) => void)[] = [];
  const view = render(<StoreProvider><Orders /></StoreProvider>);
  await screen.findByRole('article', { name: 'Order curren' });
  const stream = Events.instances[0];
  vi.mocked(fetch).mockImplementation(async (url, init) => url === '/api/orders' ? new Promise(resolve => finishes.push(resolve)) : original(url, init));
  await act(async () => window.dispatchEvent(new Event('twiggy:orders-changed')));
  await waitFor(() => expect(finishes).toHaveLength(1));
  expect(screen.queryByText('Getting your orders…')).toBeNull(); expect(stream.close).not.toHaveBeenCalled();
  await act(async () => window.dispatchEvent(new Event('twiggy:orders-changed')));
  await waitFor(() => expect(finishes).toHaveLength(2));
  await act(async () => finishes[1](Response.json([{ ...order, id: 'current', status: 'OUT_FOR_DELIVERY', can_cancel: false }])));
  expect(await screen.findByRole('heading', { name: 'Your food is on the way' })).toBeTruthy();
  await act(async () => finishes[0](Response.json([])));
  expect(screen.queryByText('No orders yet')).toBeNull(); expect(stream.close).not.toHaveBeenCalled();
  expect(Events.instances).toHaveLength(1); view.unmount(); expect(stream.close).toHaveBeenCalled();
});
it('loads new orders while preserving status updates received during the list request', async () => {
  const original = vi.mocked(fetch).getMockImplementation()!;
  render(<StoreProvider><Orders /></StoreProvider>);
  await screen.findByRole('article', { name: 'Order curren' });
  let finish!: (response: Response) => void;
  vi.mocked(fetch).mockImplementation(async (url, init) => url === '/api/orders' ? new Promise(resolve => { finish = resolve; }) : original(url, init));
  await act(async () => window.dispatchEvent(new Event('twiggy:orders-changed')));
  await waitFor(() => expect(finish).toBeTypeOf('function'));
  await act(async () => Events.instances[0].onmessage?.({ data: JSON.stringify({ ...order, id: 'current', status: 'OUT_FOR_DELIVERY', can_cancel: false }) }));
  await act(async () => finish(Response.json([{ ...order, id: 'current', status: 'PREPARING', can_cancel: false }, { ...order, id: 'new' }])));
  expect(screen.getByRole('heading', { name: 'Your food is on the way' })).toBeTruthy();
  expect(screen.getByRole('article', { name: 'Order new' })).toBeTruthy();
});
it('keeps current cards tracking if a background list refresh fails', async () => {
  const original = vi.mocked(fetch).getMockImplementation()!;
  render(<StoreProvider><Orders /></StoreProvider>);
  await screen.findByRole('article', { name: 'Order curren' });
  const stream = Events.instances[0];
  vi.mocked(fetch).mockImplementation(async (url, init) => url === '/api/orders' ? new Response('', { status: 503 }) : original(url, init));
  await act(async () => window.dispatchEvent(new Event('twiggy:orders-changed')));
  await screen.findByText('Couldn’t load your orders. Try again.');
  expect(screen.getByRole('article', { name: 'Order curren' })).toBeTruthy(); expect(stream.close).not.toHaveBeenCalled();
  vi.mocked(fetch).mockImplementation(original); fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(screen.queryByText('Getting your orders…')).toBeNull(); expect(stream.close).not.toHaveBeenCalled();
  await waitFor(() => expect(screen.queryByText('Couldn’t load your orders. Try again.')).toBeNull());
});
it('offers retry after an orders load error', async () => {
  const original = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (url, init) => url === '/api/orders' ? new Response('', { status: 503 }) : original(url, init));
  render(<StoreProvider><Orders /></StoreProvider>);
  expect(await screen.findByText('Couldn’t load your orders. Try again.')).toBeTruthy();
  vi.mocked(fetch).mockImplementation(original); fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByRole('heading', { name: 'Your food is being prepared' })).toBeTruthy();
});
it('starts with loading states before the account and order responses arrive', async () => {
  let finish!: (response: Response) => void; const original = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (url, init) => url === '/api/orders' ? new Promise(resolve => { finish = resolve; }) : original(url, init));
  render(<StoreProvider><Orders /></StoreProvider>); expect(screen.getByText('Getting your orders…')).toBeTruthy();
  await waitFor(() => expect(finish).toBeTypeOf('function')); await act(async () => finish(Response.json([]))); expect(screen.getByText('No orders yet')).toBeTruthy();
});

it('shows times only for completed progress steps in India time', () => {
  render(<OrderProgress order={{ ...order, status: 'PREPARING', timeline: [
    { status: 'PLACED', at: '2026-12-25T08:26:00Z' },
    { status: 'ACCEPTED', at: '2026-12-25T08:27:00Z' },
    { status: 'PREPARING', at: '2026-12-25T08:28:00Z' },
  ] }} />);
  const steps = screen.getByRole('list', { name: 'Order progress' }).children;
  expect(steps[0].querySelector('time')?.textContent).toBe('1:56 pm');
  expect(steps[1].querySelector('time')?.textContent).toBe('1:57 pm');
  expect(steps[2].getAttribute('aria-current')).toBe('step');
  expect(steps[2].querySelector('time')).toBeNull();
  expect(steps[3].querySelector('time')).toBeNull();
});
it('keeps profile success and token failure beside their own actions', async () => {
  const original = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (url, init) => url === '/api/tokens' && init?.method === 'POST'
    ? Response.json({ error: { code: 'UNAVAILABLE', message: 'Try creating a token again.' } }, { status: 503 }) : original(url, init));
  render(<StoreProvider><Settings /></StoreProvider>);
  const save = await screen.findByRole('button', { name: 'Save changes' });
  fireEvent.click(save);
  expect(await within(save.parentElement!).findByText('Changes saved')).toBeTruthy();
  fireEvent.change(screen.getByLabelText('App name'), { target: { value: 'Laptop' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create access key' }));
  const tokens = screen.getByRole('region', { name: 'Connected apps' });
  expect(await within(tokens).findByRole('alert')).toBeTruthy();
  expect(within(screen.getByRole('region', { name: 'Your details' })).queryByRole('alert')).toBeNull();
});
