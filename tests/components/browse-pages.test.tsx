// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import Home from '@/app/page';
import Shell from '@/components/shell';
import { StoreProvider, useGenieSession, useStore } from '@/components/store';
import { dish, profile, restaurant } from './fixtures';

const navigation = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), query: new URLSearchParams(), pathname: '/' }));
vi.mock('next/navigation', () => ({ useRouter: () => navigation, usePathname: () => navigation.pathname, useSearchParams: () => navigation.query, redirect: vi.fn() }));
vi.mock('@/components/chat', () => ({ default: () => null }));
beforeEach(() => {
  vi.clearAllMocks();
  navigation.query = new URLSearchParams();
  vi.stubGlobal('fetch', vi.fn(async (url: string) => url === '/api/me'
    ? new Response('', { status: 401 })
    : Response.json({ city: 'Bengaluru', signed_in: false, restaurants: [{ restaurant, eta_minutes: 25, from_price: 180, matches: [] }], reason: null })));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('lets a guest browse Bengaluru and choose among six cities', async () => {
  render(<StoreProvider>{await Home({ searchParams: Promise.resolve({}) })}</StoreProvider>);
  expect(await screen.findByRole('heading', { name: 'Order food in Bengaluru' })).toBeTruthy();
  expect(screen.getByRole('combobox', { name: 'City' }).querySelectorAll('option')).toHaveLength(6);
  expect(await screen.findByRole('link', { name: /Dosa stall/ })).toBeTruthy();
});

it('makes both chip rows focusable for native keyboard scrolling', async () => {
  render(<StoreProvider>{await Home({ searchParams: Promise.resolve({}) })}</StoreProvider>);
  await screen.findByRole('link', { name: /Dosa stall/ });
  for (const name of ['Cuisines', 'Restaurant filters']) {
    const row = screen.getByRole('group', { name });
    expect(row.tabIndex).toBe(0);
    row.focus();
    expect(document.activeElement).toBe(row);
  }
});

it('uses the signed-in address city and offers Account to change it', async () => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url === '/api/me') return Response.json({ ...profile, city: 'Mumbai' });
    if (url === '/api/cart') return Response.json({ items: [] });
    return Response.json({ city: 'Mumbai', signed_in: true, restaurants: [], reason: null });
  }));
  navigation.query = new URLSearchParams('city=Delhi');
  render(<StoreProvider>{await Home({ searchParams: Promise.resolve({}) })}</StoreProvider>);
  expect(await screen.findByRole('heading', { name: 'Order food in Mumbai' })).toBeTruthy();
  expect(screen.queryByRole('combobox', { name: 'City' })).toBeNull();
  expect(screen.getByRole('link', { name: 'Change' }).getAttribute('href')).toBe('/account');
});

it('keeps city, cuisine and filters in the URL and restores them after navigation', async () => {
  navigation.query = new URLSearchParams('city=Delhi&q=rice&cuisine=Biryani&veg_only=true&min_rating=4&max_eta_minutes=30');
  const page = await Home({ searchParams: Promise.resolve({}) });
  const view = render(<StoreProvider>{page}</StoreProvider>);
  expect(await screen.findByRole('heading', { name: 'Results for “rice”' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Pure veg dishes' }).getAttribute('aria-pressed')).toBe('true');
  expect(screen.getByRole('button', { name: 'Biryani' }).getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(screen.getByRole('button', { name: 'Under 30 minutes' }));
  const next = new URL(navigation.push.mock.lastCall![0], 'https://twiggy.test');
  expect(next.searchParams.get('city')).toBe('Delhi');
  expect(next.searchParams.get('q')).toBe('rice');
  expect(next.searchParams.get('cuisine')).toBe('Biryani');
  expect(next.searchParams.has('max_eta_minutes')).toBe(false);
  navigation.query = new URLSearchParams('city=Pune');
  view.rerender(<StoreProvider>{page}</StoreProvider>);
  expect(await screen.findByRole('heading', { name: 'Order food in Pune' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Pure veg dishes' }).getAttribute('aria-pressed')).toBe('false');
});

it('ignores an older search reply after the new search finishes', async () => {
  let finish!: (value: Response) => void;
  const old = new Promise<Response>(resolve => { finish = resolve; });
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url === '/api/me') return new Response('', { status: 401 });
    if (url.includes('q=old')) return old;
    return Response.json({ city: 'Bengaluru', restaurants: [{ restaurant: { ...restaurant, name: 'New result' }, eta_minutes: 25, from_price: 180, matches: [] }], reason: null });
  }));
  navigation.query = new URLSearchParams('q=old');
  const page = await Home({ searchParams: Promise.resolve({}) });
  const view = render(<StoreProvider>{page}</StoreProvider>);
  await waitFor(() => expect(fetch).toHaveBeenCalledWith(expect.stringContaining('q=old'), expect.anything()));
  navigation.query = new URLSearchParams('q=new');
  view.rerender(<StoreProvider>{page}</StoreProvider>);
  expect(await screen.findByText('New result')).toBeTruthy();
  await act(async () => finish(Response.json({ city: 'Bengaluru', restaurants: [{ restaurant: { ...restaurant, name: 'Old result' }, eta_minutes: 25, from_price: 180, matches: [] }], reason: null })));
  expect(screen.queryByText('Old result')).toBeNull();
  expect(screen.getByText('New result')).toBeTruthy();
});

it.each([
  ['No matching dishes. Ask the user whether to change veg_only; keep your diet and allergen restrictions.', /vegetarian/i],
  ["Dosa doesn't fit the user's diet or allergies. Don't relax those.", /diet or allergies/i],
  ['The matching restaurants in Bengaluru are closed.', /closed/i],
  ['No dosa is sold in Bengaluru. Ask the user whether to try a different dish.', /different dish/i],
  ['No exact match; showing partial matches.', /similar/i],
])('translates a search reason into customer words: %s', async (reason, words) => {
  navigation.query = new URLSearchParams('q=dosa');
  vi.stubGlobal('fetch', vi.fn(async (url: string) => url === '/api/me' ? new Response('', { status: 401 }) : Response.json({ city: 'Bengaluru', restaurants: [], reason })));
  const view = render(<StoreProvider>{await Home({ searchParams: Promise.resolve({}) })}</StoreProvider>);
  expect(await screen.findByText(words)).toBeTruthy();
  expect(view.container.textContent).not.toMatch(/veg_only|Ask the user|Don't relax|demo/i);
});

it('shows matching dishes outside the restaurant link and orders closed cards last', async () => {
  navigation.query = new URLSearchParams('q=dosa');
  vi.stubGlobal('fetch', vi.fn(async (url: string) => url === '/api/me' ? new Response('', { status: 401 }) : Response.json({ city: 'Bengaluru', restaurants: [
    { restaurant: { ...restaurant, id: 'R2', name: 'Closed kitchen', is_open: false }, eta_minutes: 25, from_price: 100, matches: [] },
    { restaurant, eta_minutes: 25, from_price: 343, matches: [{ ...dish, eta_minutes: 25 }] },
  ], reason: null })));
  render(<StoreProvider>{await Home({ searchParams: Promise.resolve({}) })}</StoreProvider>);
  const add = await screen.findByRole('button', { name: `Add ${dish.name}` });
  expect(add.closest('a')).toBeNull();
  expect(screen.getByRole('img', { name: 'Vegetarian' })).toBeTruthy();
  const cards = screen.getAllByRole('link', { name: /from ₹/ });
  expect(cards[0].textContent).toContain('Dosa stall');
  expect(cards[1].textContent).toContain('Closed');
  fireEvent.click(add);
  expect(navigation.push).toHaveBeenCalledWith(expect.stringContaining('/signin?next='));
});

it('fills Genie with the banner example without sending', async () => {
  function Draft() { const { prompt } = useGenieSession(); const { genieOpen } = useStore(); return <output>{genieOpen ? prompt?.text : ''}</output>; }
  render(<StoreProvider>{await Home({ searchParams: Promise.resolve({}) })}<Draft /></StoreProvider>);
  fireEvent.click(await screen.findByRole('button', { name: 'Ask Genie' }));
  expect(screen.getByText('something spicy under ₹300', { selector: 'output' })).toBeTruthy();
  expect(vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
});

it.each([true, false])('keeps undeliverable search dishes readable and only lets guests Add (signed in: %s)', async signedIn => {
  navigation.query = new URLSearchParams('q=dosa&city=Mumbai');
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url === '/api/me') return signedIn ? Response.json(profile) : new Response('', { status: 401 });
    if (url === '/api/cart') return Response.json({ items: [] });
    return Response.json({ city: signedIn ? 'Bengaluru' : 'Mumbai', signed_in: signedIn, restaurants: [
      { restaurant: { ...restaurant, city: 'Mumbai', deliverable: false }, eta_minutes: 25, from_price: 343, matches: [{ ...dish, eta_minutes: 25 }] },
    ], reason: null });
  }));
  render(<StoreProvider>{await Home({ searchParams: Promise.resolve({}) })}</StoreProvider>);
  expect(await screen.findByText(dish.name)).toBeTruthy();
  expect(screen.getAllByText('₹343').length).toBeGreaterThan(0);
  if (signedIn) {
    expect(screen.queryByRole('button', { name: /^Add / })).toBeNull();
    expect(screen.getByText("Dosa stall doesn't deliver to your address in Bengaluru.")).toBeTruthy();
    expect(screen.getByRole('link', { name: 'See restaurants in Bengaluru' }).getAttribute('href')).toBe('/');
  } else {
    fireEvent.click(screen.getByRole('button', { name: `Add ${dish.name}` }));
    expect(navigation.push).toHaveBeenCalledWith('/signin?next=%2Frestaurants%2FR1');
    expect(screen.queryByText(/doesn't deliver/)).toBeNull();
  }
});

it('keeps the header search in sync with the URL and preserves browse filters on search', async () => {
  navigation.query = new URLSearchParams('q=rice&city=Pune&cuisine=Biryani&veg_only=true');
  const view = render(<StoreProvider><Shell><main id="main">Home</main></Shell></StoreProvider>);
  const search = screen.getByRole('searchbox');
  expect((search as HTMLInputElement).value).toBe('rice');
  expect(search.getAttribute('placeholder')).toBe('Search for a dish or restaurant');
  fireEvent.change(search, { target: { value: 'dosa & rice' } });
  fireEvent.submit(screen.getByRole('search'));
  const next = new URL(navigation.push.mock.lastCall![0], 'https://twiggy.test');
  expect(next.searchParams.get('q')).toBe('dosa & rice');
  expect(next.searchParams.get('city')).toBe('Pune');
  expect(next.searchParams.get('cuisine')).toBe('Biryani');
  expect(next.searchParams.get('veg_only')).toBe('true');
  navigation.query = new URLSearchParams('q=noodles');
  view.rerender(<StoreProvider><Shell><main id="main">Home</main></Shell></StoreProvider>);
  expect((screen.getByRole('searchbox') as HTMLInputElement).value).toBe('noodles');
});

it('marks the current desktop page and gives the mobile items icons without a zero cart count', async () => {
  navigation.pathname = '/orders/O1';
  const view = render(<StoreProvider><Shell><main id="main">Order</main></Shell></StoreProvider>);
  expect(screen.getByRole('navigation', { name: 'Main navigation' }).querySelector('[aria-current=page]')?.textContent).toBe('Orders');
  const mobile = screen.getByRole('navigation', { name: 'Mobile navigation', hidden: true });
  expect(mobile.querySelector('[aria-current=page]')?.textContent).toBe('Orders');
  expect(mobile.querySelectorAll('svg')).toHaveLength(5);
  expect(screen.getByRole('button', { name: 'Ask Genie' }).querySelector('svg')).toBeTruthy();
  expect(view.container.textContent).not.toMatch(/Cart \(0\)|Cart 0|demo/i);
  await waitFor(() => expect(screen.getByRole('link', { name: 'Sign in' })).toBeTruthy());
});

it('offers a working retry when the restaurant list cannot load', async () => {
  let failing = true;
  const original = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation((url, init) => String(url).startsWith('/api/browse') && failing
    ? Promise.resolve(new Response('', { status: 503 })) : original(url, init));
  render(<StoreProvider>{await Home({ searchParams: Promise.resolve({}) })}</StoreProvider>);
  expect((await screen.findByRole('alert')).textContent).toMatch(/connection.*try again/i);
  failing = false; fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByRole('link', { name: /Dosa stall/ })).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
});


it.each(['dosa & rice', 'no match'])('offers Genie after search results with the exact search draft: %s', async words => {
  navigation.query = new URLSearchParams({ q: words });
  function Draft() { const { prompt } = useGenieSession(); const { genieOpen } = useStore(); return <output>{genieOpen ? prompt?.text : ''}</output>; }
  if (words === 'no match') {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => url === '/api/me' ? new Response('', { status: 401 }) : Response.json({ city: 'Bengaluru', restaurants: [], reason: null })));
  }
  render(<StoreProvider>{await Home({ searchParams: Promise.resolve({}) })}<Draft /></StoreProvider>);
  await screen.findByText(words === 'no match' ? /No restaurants match/ : 'Dosa stall');
  expect(screen.queryByText("Can't decide? Ask Genie")).toBeNull();
  const ask = screen.getByRole('button', { name: 'Not what you wanted? Ask Genie' });
  const result = words === 'no match' ? screen.getByText(/No restaurants match/) : screen.getByRole('article');
  expect(result.compareDocumentPosition(ask) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  fireEvent.click(ask);
  expect(screen.getByText(words, { selector: 'output' })).toBeTruthy();
  expect(vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
});
