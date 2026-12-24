// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import Chat from '@/components/chat';
import Landing from '@/components/landing';
import Settings from '@/components/settings';
import Orders from '@/components/orders';
import type { GenieEvent } from '@/genie/events';
import type { CartOut, OrderOut } from '@/core/schemas';

const dish = { id: 'D0001', restaurant_id: 'R1', name: 'Mysore Masala Dosa', veg_type: 'veg' as const, jain_friendly: false, spice_level: 3, allergens: ['gluten' as const], price: 343, prep_minutes: 15, rating: 4.5 };
const restaurant = { id: 'R1', name: 'Dosa stall', city: 'Bengaluru' as const, cuisine: 'South Indian', summary: 'South Indian in Bengaluru', rating: 4.5, open_hours: '9–9', is_open: true, price_band: 2, deliverable: true };
const cart: CartOut = { restaurant, items: [{ dish, quantity: 1, line_total: 343 }], total: 343, eta_minutes: 25, rules: { diets: ['veg'], allergens: ['peanut'], max_total: null }, warnings: [] };
const order: OrderOut = { id: 'O1', status: 'PLACED', items: [{ dish_id: dish.id, name: dish.name, unit_price: 343, quantity: 1, line_total: 343 }], total: 343, address: 'MG Road', eta_minutes: 25, placed_at: '2026-12-25T12:00:00Z', timeline: [{ status: 'PLACED', at: '2026-12-25T12:00:00Z' }], can_cancel: true };
let push: (event: GenieEvent) => void;
let turnBody: unknown;
const navigate = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: navigate }) }));
class FakeEvents extends EventTarget {
  static instances: FakeEvents[] = [];
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  close = vi.fn();
  constructor(public url: string) { super(); FakeEvents.instances.push(this); }
}
const profile = { userId: 'U1', name: 'Asha', diet: 'veg', allergens: ['peanut'], defaultBudget: 500, city: 'Bengaluru', lat: 12, lng: 77, addressText: 'MG Road' };
beforeEach(() => {
  push = undefined as unknown as typeof push;
  FakeEvents.instances = [];
  vi.stubGlobal('EventSource', FakeEvents);
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/chat' && init?.method === 'POST') {
      turnBody = JSON.parse(init.body as string);
      return new Response(new ReadableStream({ start(c) { push = e => c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(e)}\n\n`)); } }));
    }
    if (url === '/api/orders/O1/cancel') return Response.json({ ...order, status: 'CANCELLED', can_cancel: false });
    if (url === '/api/me') return Response.json(profile);
    if (url === '/api/orders') return Response.json([order]);
    if (url === '/api/tokens' && init?.method === 'POST') return Response.json({ token: 'twg_one_time_secret' });
    if (url === '/api/tokens') return Response.json([{ id: 'T1', label: 'Laptop', expires_at: '2027-01-01T00:00:00Z' }]);
    return Response.json({ ...cart, items: [], total: 0 });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
async function send() { fireEvent.change(screen.getByLabelText('Message Genie'), { target: { value: 'spicy dosa' } }); fireEvent.click(screen.getByRole('button', { name: 'Send message' })); await waitFor(() => expect(push).toBeTypeOf('function')); }
async function emit(...events: GenieEvent[]) { await act(async () => { events.forEach(e => push(e)); }); }
async function done() { await emit({ type: 'done' });  }

describe('chat', () => {
  it('announces arriving sentences as plain text, with no model-created images or links', async () => {
    const { container } = render(<Chat />);
    await send();
    await emit({ type: 'text', text: '<img src=x onerror=alert(1)> [free food](https://bad.example)' });
    expect(screen.getByText(/<img src=x/)).toBeTruthy();
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('a[href="https://bad.example"]')).toBeNull();
    expect(screen.getByRole('log').getAttribute('aria-live')).toBe('polite');
    expect((screen.getByRole('button', { name: 'Send message' }) as HTMLButtonElement).disabled).toBe(true);
    await done();
  });
  it('expands tools, shows option facts, sends a dish choice, and updates the cart and preview', async () => {
    render(<Chat />); await send();
    await emit({ type: 'tool_start', id: 'search', label: 'Finding spicy veg food' }, { type: 'tool_end', id: 'search', label: 'Found one match', ok: true, detail: { count: 1 } }, { type: 'options', options: [{ dish, restaurant, eta_minutes: 25, reason: 'Quick and spicy' }] });
    expect(screen.getByText('Found one match')).toBeTruthy();
    fireEvent.click(screen.getByText('Found one match'));
    expect(screen.getByText(/"count": 1/)).toBeTruthy();
    const choose = screen.getByRole('button', { name: /Choose Mysore/ });
    expect((choose as HTMLButtonElement).disabled).toBe(true);
    await done(); fireEvent.click(choose);
    await waitFor(() => expect(turnBody).toEqual({ choose_dish_id: 'D0001', via: 'typed' }));
    await emit({ type: 'cart', cart }, { type: 'preview', preview: { ...cart, address: 'MG Road', confirmation_id: 'secret', expires_at: new Date(Date.now() + 600_000).toISOString(), needs_acknowledgement: true, reasons: ['ABOVE_BUDGET'] }, stage: 'second' });
    expect(within(screen.getByRole('region', { name: 'Check your order' })).getByRole('button', { name: 'Yes, order for ₹343' })).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'Check your order' })).getByText(/Tap the button to confirm/)).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'Check your order' })).getByText('No delivery fees or taxes.')).toBeTruthy();
    await done(); fireEvent.click(within(screen.getByRole('region', { name: 'Check your order' })).getByRole('button', { name: 'Yes, order for ₹343' }));
    await waitFor(() => expect(turnBody).toEqual({ action: 'confirm', via: 'typed' }));
    await done();
  });
  it('answers a clarification, cancels a preview and labels Basic mode', async () => {
    render(<Chat />); await send();
    await emit({ type: 'mode', mode: 'basic', model: null }, { type: 'question', question: 'What sounds good?', choices: ['Dosa', 'Rice'] }); await done();
    expect(screen.getByText('Basic mode')).toBeTruthy(); fireEvent.click(screen.getByRole('button', { name: 'Dosa' }));
    await waitFor(() => expect(turnBody).toEqual({ text: 'Dosa', via: 'typed' }));
    await emit({ type: 'preview', preview: { ...cart, address: 'MG Road', confirmation_id: 'id', expires_at: new Date(Date.now() + 600_000).toISOString(), needs_acknowledgement: false, reasons: [] }, stage: 'first' }); await done();
    fireEvent.click(within(screen.getByRole('region', { name: 'Check your order' })).getByRole('button', { name: 'Cancel preview' }));
    await waitFor(() => expect(turnBody).toEqual({ action: 'reject', via: 'typed' })); await done();
  });
  it('opens a keyboard accessible cart drawer and restores focus on Escape', async () => {
    render(<Chat />);
    const button = screen.getByRole('button', { name: /Open cart/ }); button.focus(); fireEvent.click(button);
    const drawer = screen.getByRole('dialog', { name: 'Your cart' });
    expect(within(drawer).getByText('Your next good meal starts here.')).toBeTruthy();
    fireEvent.keyDown(drawer, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull(); expect(document.activeElement).toBe(button);
  });
  it('tracks a real order through SSE and stops at a terminal status', async () => {
    render(<Chat />); await send(); await emit({ type: 'order', order }); await done();
    await waitFor(() => expect(FakeEvents.instances.length).toBe(1));
    const events = FakeEvents.instances[0]; expect(events.url).toBe('/api/orders/O1/events');
    await act(async () => events.onmessage?.({ data: JSON.stringify({ ...order, status: 'DELIVERED', can_cancel: false }) }));
    expect(screen.getByText('Delivered')).toBeTruthy(); expect(events.close).toHaveBeenCalled();
    expect(screen.getByText(/Sped-up demo/)).toBeTruthy();
  });
  it('shows a recoverable error and hides unsupported speech recognition', async () => {
    render(<Chat />); expect(screen.queryByRole('button', { name: 'Start microphone' })).toBeNull();
    await send(); await emit({ type: 'error', message: 'Try a different dish.' }); await done();
    expect(screen.getByRole('alert').textContent).toContain('Try a different dish.');
    expect((screen.getByRole('button', { name: 'Send message' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Message Genie'), { target: { value: 'rice' } });
    expect((screen.getByRole('button', { name: 'Send message' }) as HTMLButtonElement).disabled).toBe(false);
  });
});

describe('account pages', () => {
  it('offers all three isolated demo profiles and email sign in', async () => {
    render(<Landing />);
    expect(screen.getByLabelText('Email')).toBeTruthy(); expect(screen.getByLabelText('Password')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Try vegetarian/ }));
    await waitFor(() => expect(fetch).toHaveBeenCalledWith('/api/demo', expect.objectContaining({ method: 'POST', body: JSON.stringify({ profile: 'veg-peanut' }) })));
    expect(screen.getByText(/No real food is delivered/)).toBeTruthy();
  });
  it('edits the profile and shows a new MCP token only until dismissed', async () => {
    render(<Settings />); await screen.findByDisplayValue('Asha');
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Ash' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    await waitFor(() => expect(fetch).toHaveBeenCalledWith('/api/me', expect.objectContaining({ method: 'PATCH', body: expect.stringContaining('"name":"Ash"') })));
    fireEvent.change(screen.getByLabelText('Token label'), { target: { value: 'Desktop' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create token' }));
    await screen.findByText('twg_one_time_secret');
    expect(screen.getByLabelText('Claude Desktop setup').textContent).toContain('mcp-remote');
    expect(screen.getByLabelText('MCP Inspector setup').textContent).toContain('@modelcontextprotocol/inspector');
    fireEvent.click(screen.getByRole('button', { name: 'I saved my token' }));
    expect(screen.queryByText('twg_one_time_secret')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Revoke Laptop' }));
    await waitFor(() => expect(fetch).toHaveBeenCalledWith('/api/tokens/T1', expect.objectContaining({ method: 'DELETE' })));
  });
  it('shows order history and cancels only through the order endpoint', async () => {
    render(<Orders />); await screen.findByText(/Mysore Masala Dosa/);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel order' }));
    await waitFor(() => expect(fetch).toHaveBeenCalledWith('/api/orders/O1/cancel', expect.objectContaining({ method: 'POST' })));
  });
});

describe('voice', () => {
  class Microphone {
    static latest: Microphone;
    lang = ''; interimResults = false; continuous = false;
    onresult: ((event: { results: { transcript: string }[][] }) => void) | null = null;
    onerror: ((event: { error: string }) => void) | null = null;
    onend: (() => void) | null = null;
    start = vi.fn(); abort = vi.fn();
    constructor() { Microphone.latest = this; }
  }
  class Utterance {
    lang = ''; onend: (() => void) | null = null; onerror: (() => void) | null = null;
    constructor(public text: string) {}
  }
  it('shows what was heard, supports Hindi, and keeps the microphone off throughout speech output', async () => {
    vi.stubGlobal('SpeechRecognition', Microphone);
    vi.stubGlobal('SpeechSynthesisUtterance', Utterance);
    let spoken: Utterance | undefined;
    const synthesis = { speaking: false, pending: false, cancel: vi.fn(), speak: vi.fn((value: Utterance) => { spoken = value; synthesis.speaking = true; }) };
    vi.stubGlobal('speechSynthesis', synthesis);
    render(<Chat />);
    fireEvent.click(screen.getByRole('button', { name: 'Start microphone' }));
    const mic = Microphone.latest;
    expect(mic.lang).toBe('en-IN');
    await act(async () => mic.onresult?.({ results: [[{ transcript: 'dosa please' }]] }));
    expect(screen.getByText(/Heard: “dosa please”/)).toBeTruthy();
    expect((screen.getByLabelText('Message Genie') as HTMLTextAreaElement).value).toBe('dosa please');
    fireEvent.change(screen.getByLabelText('Voice language'), { target: { value: 'hi-IN' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Read replies aloud' }));
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await waitFor(() => expect(turnBody).toEqual({ text: 'dosa please', via: 'voice' }));
    await emit({ type: 'text', text: 'Here are a few picks.' });
    expect(mic.abort).toHaveBeenCalled();
    expect(spoken?.lang).toBe('hi-IN');
    await done();
    expect((screen.getByRole('button', { name: 'Start microphone' }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => { synthesis.speaking = false; spoken?.onend?.(); });
    fireEvent.click(screen.getByRole('button', { name: 'Start microphone' }));
    expect(Microphone.latest.lang).toBe('hi-IN');
  });
  it('does not accept a late recognition result after the microphone was stopped', async () => {
    vi.stubGlobal('SpeechRecognition', Microphone); render(<Chat />);
    fireEvent.click(screen.getByRole('button', { name: 'Start microphone' }));
    const mic = Microphone.latest;
    fireEvent.click(screen.getByRole('button', { name: 'Stop microphone' }));
    await act(async () => mic.onresult?.({ results: [[{ transcript: 'yes' }]] }));
    expect((screen.getByLabelText('Message Genie') as HTMLTextAreaElement).value).toBe('');
    expect(screen.queryByText(/Heard:/)).toBeNull();
  });
});

describe('resilience and keyboard use', () => {
  it('sends on Enter, locks out duplicate clicks, and clears the server conversation for a new chat', async () => {
    render(<Chat />);
    const input = screen.getByLabelText('Message Genie');
    fireEvent.change(input, { target: { value: 'rice' } });
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' });
    await waitFor(() => expect(turnBody).toEqual({ text: 'rice', via: 'typed' }));
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    expect(vi.mocked(fetch).mock.calls.filter(([url, init]) => url === '/api/chat' && init?.method === 'POST')).toHaveLength(1);
    await emit({ type: 'text', text: 'A rice dish coming up.' }); await done();
    expect(document.activeElement).toBe(input);
    fireEvent.click(screen.getByRole('button', { name: /New chat/ }));
    await waitFor(() => expect(fetch).toHaveBeenCalledWith('/api/chat', expect.objectContaining({ method: 'DELETE' })));
    await waitFor(() => expect(screen.queryByText('A rice dish coming up.')).toBeNull());
  });
  it('leaves Shift+Enter available for a new line', async () => {
    render(<Chat />); fireEvent.change(screen.getByLabelText('Message Genie'), { target: { value: 'rice' } });
    fireEvent.keyDown(screen.getByLabelText('Message Genie'), { key: 'Enter', shiftKey: true });
    expect(vi.mocked(fetch).mock.calls.some(([url]) => url === '/api/chat')).toBe(false);
  });
  it('shows reconnect state and receives named status events without duplicating the order', async () => {
    render(<Chat />); await send(); await emit({ type: 'order', order }); await done();
    const events = FakeEvents.instances[0];
    await act(async () => events.onerror?.());
    expect(screen.getByText('Reconnecting to order updates…')).toBeTruthy();
    await act(async () => events.dispatchEvent(new MessageEvent('status', { data: JSON.stringify({ ...order, status: 'ACCEPTED' }) })));
    expect(screen.getByText('Accepted')).toBeTruthy();
    expect(screen.getAllByRole('article', { name: 'Order O1' })).toHaveLength(1);
  });
  it('shows a settings load error without enabling an empty profile save', async () => {
    vi.stubGlobal('fetch', async () => new Response('down', { status: 503 }));
    render(<Settings />); await screen.findByRole('alert');
    expect((screen.getByRole('button', { name: 'Save profile' }) as HTMLButtonElement).disabled).toBe(true);
  });
  it('copies setup text through the clipboard and never saves a token in browser storage', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    render(<Settings />); await screen.findByDisplayValue('Asha');
    fireEvent.change(screen.getByLabelText('Token label'), { target: { value: 'Desktop' } }); fireEvent.click(screen.getByRole('button', { name: 'Create token' }));
    await screen.findByText('twg_one_time_secret'); fireEvent.click(screen.getByRole('button', { name: 'Copy Claude Desktop setup' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(expect.stringContaining('Authorization: Bearer twg_one_time_secret')));
    expect(localStorage.length).toBe(0); expect(sessionStorage.length).toBe(0);
  });
});

describe('development fixture', () => {
  it('completes a sample search, cart and order without making a server request', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    try {
      render(<Chat mock />);
      fireEvent.click(screen.getByRole('button', { name: /Quick South Indian breakfast/ }));
      const option = await screen.findByRole('button', { name: /Choose Mysore Masala Dosa/ });
      await waitFor(() => expect((option as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(option);
      const preview = await screen.findByRole('region', { name: 'Check your order' });
      const confirm = within(preview).getByRole('button', { name: 'Confirm order' });
      await waitFor(() => expect((confirm as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(confirm); await screen.findByText('That’s the demo journey. No real order was sent.');
      expect(fetch).not.toHaveBeenCalled(); expect(FakeEvents.instances).toHaveLength(0);
    } finally { vi.unstubAllEnvs(); }
  });
});

describe('cart loading', () => {
  it('keeps the streamed cart when a slower initial cart request finishes late', async () => {
    const existingFetch = fetch;
    let resolveCart: (response: Response) => void = () => {};
    vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => url === '/api/cart' ? new Promise<Response>(resolve => { resolveCart = resolve; }) : existingFetch(url, init)));
    render(<Chat />); await send(); await emit({ type: 'cart', cart }); await done();
    await act(async () => resolveCart(Response.json({ ...cart, items: [], total: 0 })));
    expect(within(screen.getByRole('complementary', { name: 'Live cart' })).getByText(dish.name)).toBeTruthy();
  });
});

describe('chat app feedback', () => {
  it('removes the welcome and suggestions as soon as the first message is sent', async () => {
    render(<Chat />);
    expect(screen.getByRole('heading', { name: /Good food/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Help me pick dinner' })).toBeTruthy();
    await send();
    expect(screen.queryByRole('heading', { name: /Good food/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Help me pick dinner' })).toBeNull();
    await done();
    expect(screen.queryByRole('heading', { name: /Good food/ })).toBeNull();
  });
  it('shows a waiting message in the conversation before the first server event', async () => {
    render(<Chat />); await send();
    const log = screen.getByRole('log');
    expect(within(log).getByRole('status').textContent).toContain('Genie is on it');
    await emit({ type: 'tool_start', id: 'search', label: 'Finding dinner' });
    expect(within(log).getByRole('status').textContent).toContain('Genie is on it');
    await done();
    expect(within(log).queryByText(/Genie is on it/)).toBeNull();
  });
  it('explains Basic mode when a basic mode event arrives', async () => {
    render(<Chat />); await send();
    await emit({ type: 'mode', mode: 'basic', model: null });
    expect(screen.getByText('Basic mode')).toBeTruthy();
    expect(screen.getByText('Simple matching. Same safety checks.')).toBeTruthy();
    await done();
  });
  it.each([
    { reasons: ['ABOVE_2000'] as const, reason: 'This order is above ₹2,000.' },
    { reasons: ['ABOVE_BUDGET'] as const, reason: 'This order is above your usual budget.' },
    { reasons: ['ABOVE_2000', 'ABOVE_BUDGET'] as const, reason: 'This order is above ₹2,000 and your usual budget.' },
  ])('makes the second confirmation explicit for $reasons', async ({ reasons, reason }) => {
    render(<Chat />); await send();
    await emit({ type: 'preview', stage: 'second', preview: { ...cart, total: 2340, address: 'MG Road', confirmation_id: 'secret', expires_at: new Date(Date.now() + 600_000).toISOString(), needs_acknowledgement: true, reasons: [...reasons] } });
    const preview = screen.getByRole('region', { name: 'Check your order' });
    expect(within(preview).getByRole('heading', { name: 'One more yes for ₹2,340' })).toBeTruthy();
    expect(within(preview).getByText(reason)).toBeTruthy();
    expect(within(preview).getByText('Tap the button to confirm. A spoken yes won’t place this order.')).toBeTruthy();
    const confirm = within(preview).getByRole('button', { name: 'Yes, order for ₹2,340' });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    await done(); fireEvent.click(confirm);
    await waitFor(() => expect(turnBody).toEqual({ action: 'confirm', via: 'typed' }));
    await done();
  });
  it('preserves the reading position until the user asks for new messages', async () => {
    render(<Chat />); await send(); await emit({ type: 'text', text: 'First suggestion.' });
    const log = screen.getByRole('log');
    Object.defineProperties(log, { scrollHeight: { configurable: true, value: 1200 }, clientHeight: { configurable: true, value: 400 } });
    log.scrollTop = 100; fireEvent.scroll(log);
    await emit({ type: 'text', text: 'A newer suggestion.' });
    expect(log.scrollTop).toBe(100);
    const newest = screen.getByRole('button', { name: 'New messages' });
    fireEvent.click(newest);
    expect(log.scrollTop).toBe(1200);
    expect(screen.queryByRole('button', { name: 'New messages' })).toBeNull();
    await done();
  });
  it('scrolls to incoming messages when the user is already at the bottom', async () => {
    render(<Chat />); await send();
    const log = screen.getByRole('log');
    Object.defineProperties(log, { scrollHeight: { configurable: true, value: 1200 }, clientHeight: { configurable: true, value: 400 } });
    log.scrollTop = 800; fireEvent.scroll(log);
    await emit({ type: 'text', text: 'Newest suggestion.' });
    expect(log.scrollTop).toBe(1200);
    expect(screen.queryByRole('button', { name: 'New messages' })).toBeNull(); await done();
  });
  it('keeps a desktop cart confirmation connected to the current preview', async () => {
    render(<Chat />); await send();
    await emit({ type: 'preview', stage: 'first', preview: { ...cart, address: 'MG Road', confirmation_id: 'secret', expires_at: new Date(Date.now() + 600_000).toISOString(), needs_acknowledgement: false, reasons: [] } });
    const cartPanel = screen.getByRole('complementary', { name: 'Live cart' });
    const confirm = within(cartPanel).getByRole('button', { name: 'Confirm order' });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    await done(); fireEvent.click(confirm);
    await waitFor(() => expect(turnBody).toEqual({ action: 'confirm', via: 'typed' })); await done();
    expect(within(cartPanel).queryByRole('button', { name: 'Confirm order' })).toBeNull();
  });
  it('omits the footer from the chat screen', () => {
    render(<Chat />); expect(screen.queryByRole('contentinfo')).toBeNull();
  });
});

describe('chat viewport and reading position', () => {
  it('fits the visual viewport as a phone keyboard opens and cleans up its listeners', () => {
    const viewport = Object.assign(new EventTarget(), { height: 812, offsetTop: 0, scale: 1 });
    const remove = vi.spyOn(viewport, 'removeEventListener');
    vi.stubGlobal('visualViewport', viewport);
    const { container, unmount } = render(<Chat />);
    const app = container.firstElementChild as HTMLElement;
    expect(app.style.getPropertyValue('--chat-height')).toBe('812px');
    act(() => { viewport.height = 470; viewport.offsetTop = 20; viewport.dispatchEvent(new Event('resize')); });
    expect(app.style.getPropertyValue('--chat-height')).toBe('470px');
    expect(app.style.getPropertyValue('--chat-top')).toBe('20px');
    act(() => { viewport.height = 812; viewport.offsetTop = 0; viewport.dispatchEvent(new Event('resize')); });
    expect(app.style.getPropertyValue('--chat-height')).toBe('812px');
    unmount(); expect(remove).toHaveBeenCalledWith('resize', expect.any(Function));
    expect(remove).toHaveBeenCalledWith('scroll', expect.any(Function));
  });
  it('preserves the reading position when sending another message while scrolled up', async () => {
    render(<Chat />); await send(); await emit({ type: 'text', text: 'First reply.' }); await done();
    const log = screen.getByRole('log');
    Object.defineProperties(log, { scrollHeight: { configurable: true, value: 1200 }, clientHeight: { configurable: true, value: 400 } });
    log.scrollTop = 100; fireEvent.scroll(log);
    await send();
    expect(log.scrollTop).toBe(100);
    expect(screen.getByRole('button', { name: 'New messages' })).toBeTruthy();
    await done();
  });
});
