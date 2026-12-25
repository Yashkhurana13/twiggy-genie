// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('lets a guest browse Bengaluru and choose among six cities', async () => {
  render(<StoreProvider>{await Home({ searchParams: Promise.resolve({}) })}</StoreProvider>);
  expect(await screen.findByRole('heading', { name: 'Order food in Bengaluru' })).toBeTruthy();
  expect(screen.getByRole('combobox', { name: 'City' }).querySelectorAll('option')).toHaveLength(6);
  const menu = await within(screen.getByRole('region', { name: 'Restaurants open now' })).findByRole('link', { name: /Dosa stall/ });
  expect(new URL(menu.getAttribute('href')!, 'https://twiggy.test').searchParams.get('city')).toBe('Bengaluru');
});

it.each([
  ['jain', ['Idli', 'Rasmalai']],
  ['eggetarian', ['Brownie']],
] as const)('keeps craving choices appropriate for %s diets', async (diet, expected) => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => url === '/api/me' ? Response.json({ ...profile, diet }) : url === '/api/cart' ? Response.json({ items: [] }) : Response.json({ restaurants: [], reason: null })));
  render(<StoreProvider>{await Home({ searchParams: Promise.resolve({}) })}</StoreProvider>);
  await screen.findByText('Delivering to Bengaluru ·');
  const tiles = within(screen.getByRole('region', { name: "What's on your mind?" }));
  for (const name of expected) expect(tiles.getByRole('link', { name })).toBeTruthy();
  expect(tiles.queryByRole('link', { name: 'Butter Chicken' })).toBeNull();
  expect(tiles.queryByRole('link', { name: 'Fish' })).toBeNull();
  if (diet === 'jain') expect(tiles.getAllByRole('link')).toHaveLength(2);
});

it.each([['rating', 'A'], ['fastest', 'B'], ['price', 'C']] as const)('sorts restaurants by %s server values', async (sort, first) => {
  navigation.query = new URLSearchParams({ q: 'food', sort });
  const values = [{ name: 'A', rating: 4.9, eta_minutes: 40, from_price: 300 }, { name: 'B', rating: 4.5, eta_minutes: 10, from_price: 200 }, { name: 'C', rating: 4, eta_minutes: 30, from_price: 100 }];
  vi.stubGlobal('fetch', vi.fn(async (url: string) => url === '/api/me' ? new Response('', { status: 401 }) : Response.json({ restaurants: values.map(value => ({ ...value, restaurant: { ...restaurant, id: value.name, name: value.name }, matches: [] })), reason: null })));
  render(<StoreProvider>{await Home({ searchParams: Promise.resolve({}) })}</StoreProvider>);
  const links = await screen.findAllByRole('link', { name: /View menu/ });
  expect(within(links[0]).getByRole('heading', { name: first })).toBeTruthy();
  expect(vi.mocked(fetch).mock.calls.find(([url]) => String(url).startsWith('/api/browse'))?.[0]).not.toContain('sort=');
});

it('makes both chip rows focusable for native keyboard scrolling', async () => {
  render(<StoreProvider>{await Home({ searchParams: Promise.resolve({}) })}</StoreProvider>);
  await within(screen.getByRole('region', { name: 'Restaurants open now' })).findByRole('link', { name: /Dosa stall/ });
  fireEvent.click(screen.getByText('Cuisines', { selector: 'summary' }));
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
  expect(screen.getByRole('button', { name: 'Pure veg' }).getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(screen.getByText('Cuisines', { selector: 'summary' }));
  expect(screen.getByRole('button', { name: 'Biryani' }).getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(screen.getByRole('button', { name: 'Under 30 min' }));
  const next = new URL(navigation.push.mock.lastCall![0], 'https://twiggy.test');
  expect(next.searchParams.get('city')).toBe('Delhi');
  expect(next.searchParams.get('q')).toBe('rice');
  expect(next.searchParams.get('cuisine')).toBe('Biryani');
  expect(next.searchParams.has('max_eta_minutes')).toBe(false);
  navigation.query = new URLSearchParams('city=Pune');
  view.rerender(<StoreProvider>{page}</StoreProvider>);
  expect(await screen.findByRole('heading', { name: 'Order food in Pune' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Pure veg' }).getAttribute('aria-pressed')).toBe('false');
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
  const cards = screen.getAllByRole('link', { name: /View menu/ });
  expect(cards[0].textContent).toContain('Dosa stall');
  expect(cards[1].textContent).toContain('Closed');
  fireEvent.click(add);
  expect(navigation.push).toHaveBeenCalledWith(expect.stringContaining('/signin?next='));
});

it('fills Genie with the banner example without sending', async () => {
  function Draft() { const { prompt } = useGenieSession(); const { genieOpen } = useStore(); return <output>{genieOpen ? prompt?.text : ''}</output>; }
  render(<StoreProvider>{await Home({ searchParams: Promise.resolve({}) })}<Draft /></StoreProvider>);
  const field = await screen.findByPlaceholderText('Something spicy under ₹300');
  fireEvent.change(field, { target: { value: 'Dosa for two under ₹500' } });
  fireEvent.click(screen.getByRole('button', { name: 'Ask Genie' }));
  expect(screen.getByText('Dosa for two under ₹500', { selector: 'output' })).toBeTruthy();
  expect(screen.getByText('Genie only suggests food that fits your diet, allergies and budget.')).toBeTruthy();
  expect(vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
});

it('shows real craving links in order, keeping the city and hiding diet-blocked tiles', async () => {
  navigation.query = new URLSearchParams('city=Pune');
  const view = render(<StoreProvider>{await Home({ searchParams: Promise.resolve({}) })}</StoreProvider>);
  const cravings = await screen.findByRole('region', { name: "What's on your mind?" });
  expect(within(cravings).getAllByRole('link').map(link => link.textContent)).toEqual(['Dosa', 'Biryani', 'Pav Bhaji', 'Noodles', 'Paneer', 'Pani Puri', 'Idli', 'Butter Chicken', 'Thali', 'Chole Bhature', 'Fried Rice', 'Fish', 'Salad', 'Gulab Jamun', 'Brownie', 'Rasmalai']);
  for (const link of within(cravings).getAllByRole('link')) expect(new URL(link.getAttribute('href')!, 'https://twiggy.test').searchParams.get('city')).toBe('Pune');
  view.unmount();
  const original = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation((url, init) => url === '/api/me' ? Promise.resolve(Response.json(profile)) : url === '/api/cart' ? Promise.resolve(Response.json({ items: [] })) : original(url, init));
  render(<StoreProvider>{await Home({ searchParams: Promise.resolve({}) })}</StoreProvider>);
  await screen.findByText('Delivering to Bengaluru ·');
  const safe = screen.getByRole('region', { name: "What's on your mind?" });
  for (const name of ['Butter Chicken', 'Fish', 'Brownie']) expect(within(safe).queryByRole('link', { name })).toBeNull();
});

it('sorts loaded results without another request and caps top rated at eight open restaurants', async () => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => url === '/api/me' ? new Response('', { status: 401 }) : Response.json({ restaurants: Array.from({ length: 10 }, (_, i) => ({ restaurant: { ...restaurant, id: String(i), name: `Kitchen ${i}`, rating: 5 - i / 10, is_open: i !== 0 }, eta_minutes: 40 - i, from_price: 300 - i, matches: [] })), reason: null })));
  const page = await Home({ searchParams: Promise.resolve({}) });
  const view = render(<StoreProvider>{page}</StoreProvider>);
  const top = await screen.findByRole('region', { name: 'Top rated in Bengaluru' });
  await waitFor(() => expect(within(top).getAllByRole('link')).toHaveLength(8));
  expect(within(top).getAllByRole('link')[0].textContent).toContain('Kitchen 1');
  const requests = vi.mocked(fetch).mock.calls.length;
  fireEvent.change(screen.getByLabelText('Sort restaurants'), { target: { value: 'price' } });
  navigation.query = new URLSearchParams(new URL(navigation.push.mock.lastCall![0], 'https://twiggy.test').search);
  view.rerender(<StoreProvider>{page}</StoreProvider>);
  const open = screen.getByRole('region', { name: 'Restaurants open now' });
  expect(within(open).getAllByRole('link')[0].textContent).toContain('Kitchen 9');
  expect(vi.mocked(fetch).mock.calls).toHaveLength(requests);
  expect(screen.getByRole('region', { name: 'Closed now' }).textContent).toContain('Kitchen 0');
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
  expect((await within(screen.getByRole('region', { name: 'Restaurants open now' })).findByRole('link', { name: /Dosa stall/ }))).toBeTruthy();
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

it('uses the approved Paneer and Biryani craving photos', async () => {
  render(<StoreProvider>{await Home({ searchParams: Promise.resolve({}) })}</StoreProvider>);
  const region = await screen.findByRole('region', { name: "What's on your mind?" });
  for (const [name, slug] of [['Paneer', 'kadai-paneer'], ['Biryani', 'veg-dum-biryani']]) {
    expect(within(region).getByRole('link', { name }).querySelector('img')?.getAttribute('src')).toBe(`/food/${slug}-800.webp`);
  }
});

it('scrolls top rated restaurants from the title controls', async () => {
  render(<StoreProvider>{await Home({ searchParams: Promise.resolve({}) })}</StoreProvider>);
  const rail = await screen.findByLabelText('Top rated restaurants');
  Object.defineProperty(rail, 'clientWidth', { value: 1200 });
  rail.scrollBy = vi.fn();
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  fireEvent.click(screen.getByRole('button', { name: 'Next top rated restaurants' }));
  expect(rail.scrollBy).toHaveBeenLastCalledWith({ left: 1200, behavior: 'smooth' });
  fireEvent.click(screen.getByRole('button', { name: 'Previous top rated restaurants' }));
  expect(rail.scrollBy).toHaveBeenLastCalledWith({ left: -1200, behavior: 'smooth' });
});

it('uses matching chevrons with the previous rail control mirrored', async () => {
  render(<StoreProvider>{await Home({ searchParams: Promise.resolve({}) })}</StoreProvider>);
  for (const label of ['foods', 'top rated restaurants']) {
    const previous = screen.getByRole('button', { name: `Previous ${label}` }).querySelector('svg');
    const next = screen.getByRole('button', { name: `Next ${label}` }).querySelector('svg');
    expect(next?.querySelector('path')?.getAttribute('d')).toBe('m9 6 6 6-6 6');
    expect(previous?.querySelector('path')?.getAttribute('d')).toBe(next?.querySelector('path')?.getAttribute('d'));
    expect(previous?.style.transform).toBe('scaleX(-1)');
    expect(next?.style.transform).toBe('');
  }
});

it('prioritizes the first four restaurant photos in both the top rated rail and open grid', async () => {
  const restaurants = Array.from({ length: 8 }, (_, i) => ({
    restaurant: { ...restaurant, id: `R00${i + 1}`, name: `Restaurant ${i + 1}`, rating: 5 - i / 10 },
    eta_minutes: 25, from_price: 180, matches: [],
  }));
  vi.stubGlobal('fetch', vi.fn(async (url: string) => url === '/api/me'
    ? new Response('', { status: 401 })
    : Response.json({ city: 'Bengaluru', signed_in: false, restaurants, reason: null })));
  render(<StoreProvider>{await Home({ searchParams: Promise.resolve({}) })}</StoreProvider>);
  await within(screen.getByRole('region', { name: 'Top rated in Bengaluru' })).findByRole('link', { name: /Restaurant 1 / });
  for (const region of ['Top rated in Bengaluru', 'Restaurants open now']) {
    const cards = within(screen.getByRole('region', { name: region })).getAllByRole('link');
    expect(cards).toHaveLength(8);
    cards.forEach((card, index) => {
      const image = card.querySelector('img');
      expect(image?.getAttribute('loading')).toBe(index < 4 ? 'eager' : 'lazy');
      expect(image?.getAttribute('fetchpriority')).toBe(index < 4 ? 'high' : 'auto');
    });
  }
});

it.each([['/', '69px'], ['/restaurants/R1', '0px']])('reserves only the phone search height for sticky content on %s', (pathname, expected) => {
  navigation.pathname = pathname;
  let phone = true;
  vi.stubGlobal('matchMedia', () => ({ matches: phone }));
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return new DOMRect(0, 0, 375, this.tagName === 'FORM' ? 69 : this.tagName === 'HEADER' ? 133 : 0);
  });
  const view = render(<StoreProvider><Shell><main id="main">Food</main></Shell></StoreProvider>);
  const frame = view.container.firstElementChild as HTMLElement;
  expect(frame.style.getPropertyValue('--browse-sticky-top')).toBe(expected);
  phone = false;
  fireEvent(window, new Event('resize'));
  expect(frame.style.getPropertyValue('--browse-sticky-top')).toBe('133px');
  navigation.pathname = '/';
});
