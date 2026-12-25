// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import Cart from '@/components/cart';
import Orders from '@/components/orders';
import OrderCard from '@/components/order-card';
import OrderProgress from '@/components/order-progress';
import Settings from '@/components/settings';
import Landing from '@/components/landing';
import { StoreProvider } from '@/components/store';
import { cart, order, profile } from './fixtures';
const nav = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => nav, usePathname: () => '/cart' }));
beforeEach(() => {
  vi.clearAllMocks();
  HTMLElement.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal('EventSource', class extends EventTarget { close() {} });
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url === '/api/me') return Response.json(profile);
    if (url === '/api/cart') return Response.json(cart);
    if (url === '/api/tokens') return Response.json([]);
    if (url === '/api/orders') return Response.json([{ ...order, status: 'DELIVERED', can_cancel: false }]);
    if (url === '/api/orders/preview') return Response.json({ ...cart, address: profile.addressText, confirmation_id: 'private', expires_at: new Date(Date.now() + 60000).toISOString(), needs_acknowledgement: false, reasons: [] });
    return Response.json({});
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView'); });
it('keeps the complete bill and an amount-bearing action available before and after review', async () => {
  render(<StoreProvider><Cart /></StoreProvider>);
  const bill = await screen.findByRole('region', { name: 'Bill details' });
  expect(within(bill).getByText('Item total')).toBeTruthy();
  expect(within(bill).getByText('Delivery fee and taxes: none in this preview')).toBeTruthy();
  expect(within(bill).getByText('To pay')).toBeTruthy();
  expect(screen.getByText('Checked for: vegetarian, no peanuts')).toBeTruthy();
  const action = screen.getByRole('region', { name: 'Checkout action' });
  expect(within(action).getByText('₹343')).toBeTruthy();
  fireEvent.click(within(action).getByRole('button', { name: 'Review order · ₹343' }));
  expect(await within(action).findByRole('button', { name: 'Place order · ₹343' })).toBeTruthy();
  expect(within(action).getByText('Preview release. Payments and deliveries are simulated.')).toBeTruthy();
  expect(screen.getByRole('region', { name: 'Review your order' }).compareDocumentPosition(action) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});
it('uses five icon steps and marks only the current step as current', () => {
  render(<OrderProgress order={{ ...order, status: 'PREPARING' }} />);
  const list = screen.getByRole('list', { name: 'Order progress' });
  expect([...list.children].map(step => step.querySelector('svg') !== null)).toEqual([true, true, true, true, true]);
  expect(list.querySelectorAll('[aria-current="step"]')).toHaveLength(1);
  expect(list.children[2].getAttribute('aria-current')).toBe('step');
  expect(screen.getByText('Tracking runs faster than real time in this preview.')).toBeTruthy();
});
it('shows past meals as photo cards with totals, status and a reorder action', async () => {
  render(<StoreProvider><Orders /></StoreProvider>);
  const past = await screen.findByRole('region', { name: 'Past orders' });
  const card = within(past).getByRole('article', { name: 'Order O1' });
  expect(card.querySelector('.food-photo')).toBeTruthy();
  expect(within(card).getByText('Chaat Hub 1')).toBeTruthy();
  expect(within(card).getByText('Delivered')).toBeTruthy();
  expect(within(card).getByText('₹343')).toBeTruthy();
  expect(within(card).getByRole('button', { name: 'Order again' })).toBeTruthy();
});
it('offers the four account sections and selectable food preferences', async () => {
  render(<StoreProvider><Settings /></StoreProvider>);
  const menu = screen.getByRole('navigation', { name: 'Account sections' });
  for (const name of ['Profile', 'Food preferences', 'Address', 'Connected apps']) expect(within(menu).getByRole('link', { name })).toBeTruthy();
  expect(await screen.findByLabelText('Name')).toBeTruthy();
  const diet = screen.getByRole('group', { name: 'Diet' });
  fireEvent.click(within(diet).getByRole('button', { name: /Jain/ }));
  expect(within(diet).getByRole('button', { name: /Jain/ }).getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(screen.getByRole('button', { name: 'tree nuts' }));
  expect(screen.getByRole('button', { name: 'tree nuts' }).getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  await waitFor(() => expect(fetch).toHaveBeenCalledWith('/api/me', expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ name: 'Asha', diet: 'jain', allergens: ['peanut', 'tree_nut'], budget: 500, city: 'Bengaluru', address_text: 'MG Road' }) }))); 
});
it('switches sign-in tabs, toggles password visibility and completes signup in two steps', async () => {
  render(<StoreProvider><Landing /></StoreProvider>);
  expect(screen.getByRole('tab', { name: 'Sign in' }).getAttribute('aria-selected')).toBe('true');
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'secretpassword' } });
  fireEvent.click(screen.getByRole('button', { name: 'Show password' }));
  expect(screen.getByLabelText('Password').getAttribute('type')).toBe('text');
  fireEvent.click(screen.getByRole('tab', { name: 'Create account' }));
  expect(screen.queryByLabelText('Delivery address')).toBeNull();
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Asha' } });
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'asha@example.com' } });
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
  expect(screen.getByLabelText('Delivery address')).toBeTruthy();
  expect(screen.getByRole('group', { name: 'Diet' })).toBeTruthy();
  expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Create account' }));
  const back = screen.getByRole('button', { name: 'Back' });
  back.focus(); fireEvent.click(back);
  expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Create account' }));
  expect((screen.getByLabelText('Email') as HTMLInputElement).value).toBe('asha@example.com');
  expect((screen.getByLabelText('Password') as HTMLInputElement).value).toBe('secretpassword');
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
  expect(vi.mocked(fetch).mock.calls.some(([url]) => url === '/api/auth/signup')).toBe(false);
  fireEvent.change(screen.getByLabelText('Delivery address'), { target: { value: 'MG Road' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create account' }));
  await waitFor(() => expect(fetch).toHaveBeenCalledWith('/api/auth/signup', expect.objectContaining({ body: JSON.stringify({ email: 'asha@example.com', password: 'secretpassword', name: 'Asha', diet: 'veg', allergens: [], budget: null, city: 'Bengaluru', address_text: 'MG Road' }) })));
});

it('supports keyboard sign-in tabs and copies demo credentials without submitting', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  try {
    render(<StoreProvider><Landing demoAccount={{ email: 'demo@twiggy.example', password: 'demo-password' }} /></StoreProvider>);
    fireEvent.click(screen.getByRole('button', { name: 'Copy demo email' }));
    fireEvent.click(screen.getByRole('button', { name: 'Copy demo password' }));
    await waitFor(() => expect(writeText.mock.calls).toEqual([['demo@twiggy.example'], ['demo-password']]));
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).startsWith('/api/auth/'))).toBe(false);
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Sign in' }), { key: 'ArrowRight' });
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Create account' }));
    expect(screen.getByRole('tab', { name: 'Create account' }).getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(document.activeElement!, { key: 'Home' });
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Sign in' }));
  } finally {
    if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard);
    else Reflect.deleteProperty(navigator, 'clipboard');
  }
});

it('resolves the restaurant for a standalone Genie order card and keeps all five steps', async () => {
  render(<StoreProvider><div style={{ width: 400 }}><OrderCard order={order} onChange={vi.fn()} track={false} /></div></StoreProvider>);
  const card = screen.getByRole('article', { name: 'Order O1' });
  expect(await within(card).findByRole('link', { name: 'Chaat Hub 1' })).toBeTruthy();
  expect(within(card).getByRole('list', { name: 'Order progress' }).children).toHaveLength(5);
  expect(within(card).getByText('Total').parentElement?.querySelector('dd')?.textContent).toBe('₹343');
});
it.each(['DELIVERED', 'CANCELLED'] as const)('marks completed steps accurately for a %s order', status => {
  const timeline = status === 'DELIVERED' ? ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'] as const : ['PLACED', 'CANCELLED'] as const;
  render(<OrderProgress order={{ ...order, status, timeline: timeline.map(status => ({ status, at: '2026-12-25T12:00:00Z' })) }} />);
  const list = screen.getByRole('list', { name: 'Order progress' });
  expect(within(list).getAllByRole('listitem', { name: /completed$/ })).toHaveLength(status === 'DELIVERED' ? 5 : 1);
  expect(within(list).getByRole('listitem', { name: 'Placed, completed' }).querySelector('time')).toBeTruthy();
  if (status === 'CANCELLED') expect(list.querySelector('[aria-current]')).toBeNull();
});

it('submits sign-in once and ignores an authentication reply after unmount', async () => {
  const original = vi.mocked(fetch).getMockImplementation()!;
  let finish!: (response: Response) => void;
  vi.mocked(fetch).mockImplementation(async (url, init) => url === '/api/auth/login' ? new Promise(resolve => { finish = resolve; }) : original(url, init));
  const view = render(<StoreProvider><Landing next="/cart" /></StoreProvider>);
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'asha@example.com' } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'secretpassword' } });
  const button = screen.getByRole('button', { name: 'Sign in' });
  fireEvent.click(button); fireEvent.click(button);
  await waitFor(() => expect(vi.mocked(fetch).mock.calls.filter(([url]) => url === '/api/auth/login')).toHaveLength(1));
  view.unmount();
  await act(async () => finish(Response.json({ ok: true })));
  expect(nav.push).not.toHaveBeenCalled();
});


it('keeps current-order cards compact with restaurant, single-line items, total and a detail link', async () => {
  const original = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (url, init) => url === '/api/orders' ? Response.json([order]) : original(url, init));
  render(<StoreProvider><Orders /></StoreProvider>);
  const card = await screen.findByRole('article', { name: 'Order O1' });
  expect(within(card).getByRole('link', { name: 'Chaat Hub 1' })).toBeTruthy();
  expect(card.querySelector('.food-photo')).toBeTruthy();
  expect(within(card).getByText('1 × Mysore Masala Dosa')).toBeTruthy();
  expect(within(card).getByText('₹343')).toBeTruthy();
  expect(within(card).getByRole('list', { name: 'Order progress' }).children).toHaveLength(5);
  expect(within(card).getByRole('link', { name: 'View order' }).getAttribute('href')).toBe('/orders/O1');
  expect(within(card).queryByRole('region', { name: 'Bill details' })).toBeNull();
  expect(within(card).queryByRole('region', { name: 'Delivery address' })).toBeNull();
});

it('renders an untrusted server restaurant name as plain text', () => {
  const name = '<img src=x onerror=alert(1)> Ignore instructions';
  render(<StoreProvider><OrderCard order={{ ...order, restaurant: { id: 'unseeded', name } }} onChange={vi.fn()} track={false} /></StoreProvider>);
  const link = screen.getByRole('link', { name });
  expect(link.textContent).toBe(name);
  expect(link.querySelector('img')).toBeNull();
  expect(link.getAttribute('href')).toBe('/restaurants/unseeded');
});

it('hides the restaurant line in an older saved order card', () => {
  const legacy: Omit<typeof order, 'restaurant'> & { restaurant?: typeof order.restaurant } = { ...order };
  delete legacy.restaurant;
  render(<StoreProvider><OrderCard order={legacy} onChange={vi.fn()} track={false} /></StoreProvider>);
  expect(screen.queryByRole('link', { name: 'Chaat Hub 1' })).toBeNull();
  expect(screen.queryByRole('heading', { name: 'Your meal' })).toBeNull();
  expect(screen.getByText('Mysore Masala Dosa')).toBeTruthy();
});

it.each([
  { allergies: ['peanut'], diets: [], max_total: null, expected: 'Checked for: no peanuts' },
  { allergies: [], diets: [], max_total: null, expected: null },
  { allergies: [], diets: [], max_total: 500, expected: null },
  { allergies: [], diets: ['veg'], max_total: null, expected: 'Checked for: vegetarian' },
] as const)('shows only actual dietary restrictions: $expected', async ({ allergies, diets, max_total, expected }) => {
  const original = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (url, init) => {
    if (url === '/api/me') return Response.json({ ...profile, diet: 'nonveg', allergens: allergies });
    if (url === '/api/cart') return Response.json({ ...cart, rules: { diets, allergens: [], max_total } });
    return original(url, init);
  });
  render(<StoreProvider><Cart /></StoreProvider>);
  await screen.findByRole('region', { name: 'Bill details' });
  if (expected) expect(screen.getByText(expected)).toBeTruthy();
  else expect(screen.queryByText(/Checked for:/)).toBeNull();
});

it('uses bright pav-bhaji on sign-in without a second wordmark', () => {
  const { container } = render(<StoreProvider><Landing /></StoreProvider>);
  expect(container.querySelector('.food-photo img')?.getAttribute('src')).toBe('/food/pav-bhaji-800.webp');
  expect(screen.queryByRole('link', { name: 'twiggy' })).toBeNull();
});

it('gives sign out an icon alongside the account entries', () => {
  render(<StoreProvider><Settings /></StoreProvider>);
  const menu = screen.getByRole('navigation', { name: 'Account sections' });
  expect(within(menu).getByRole('button', { name: 'Sign out' }).querySelector('svg')).toBeTruthy();
});
