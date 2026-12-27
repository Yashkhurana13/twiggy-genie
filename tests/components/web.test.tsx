// @vitest-environment jsdom
import { installDialogSupport } from './dialog-support';
import { DEMO_ACCOUNT } from '@/core/demo-account';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render as renderUI, screen, waitFor, within } from '@testing-library/react';
import { useEffect, type ReactElement } from 'react';
import { StoreProvider, useStore } from '@/components/store';
import Chat from '@/components/chat';
import Landing from '@/components/landing';
import SignInPage from '@/app/signin/page';
import Settings from '@/components/settings';
import Orders from '@/components/orders';
import ChatMessage from '@/components/chat-message';
import type { CartOut, OrderOut } from '@/core/schemas';
import type { GenieEvent } from '@/genie/events';
import { dish, restaurant, cart, order, profile, token } from './fixtures';
import type { SignUpInput } from '@/core/users';
const demoAccount = DEMO_ACCOUNT;
let push: (event: GenieEvent) => void;
let turnBody: unknown;
let serverCart: CartOut;
let savedReply: string;
let spokenLanguage: string;
const navigate = vi.fn();
const replace = vi.fn();
const router = { push: navigate, replace };
vi.mock('next/navigation', () => ({ useRouter: () => router, usePathname: () => '/', useSearchParams: () => new URLSearchParams() }));
function OpenGenie() {
  const { ready, openGenie } = useStore();
  useEffect(() => { if (ready) openGenie(); }, [ready, openGenie]);
  return null;
}
async function render(ui: ReactElement) {
  let view!: ReturnType<typeof renderUI>;
  await act(async () => { view = renderUI(<StoreProvider><OpenGenie />{ui}</StoreProvider>); });
  return view;
}
class FakeEvents extends EventTarget {
  static instances: FakeEvents[] = [];
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  close = vi.fn();
  constructor(public url: string) { super(); FakeEvents.instances.push(this); }
}
beforeEach(() => {
  installDialogSupport();
  localStorage.clear();
  savedReply = ''; spokenLanguage = 'en-IN';
  vi.clearAllMocks();
  serverCart = { ...cart, items: [], total: 0 };
  push = undefined as unknown as typeof push;
  FakeEvents.instances = [];
  vi.stubGlobal('EventSource', FakeEvents);
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/voice/speak') return Response.json({ text: savedReply, language: spokenLanguage });
    if (url === '/api/chat' && init?.method === 'POST') {
      turnBody = JSON.parse(init.body as string);
      return new Response(new ReadableStream({ start(c) { push = e => c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(e)}\n\n`)); } }));
    }
    if (url === '/api/chat' && init?.method === 'DELETE') return Response.json({ ok: true });
    if (url === '/api/chat') return Response.json({ messages: [], options: [], preview: null, cart: { ...cart, items: [], total: 0 }, order: null });
    if (url === '/api/orders/O1/cancel') return Response.json({ ...order, status: 'CANCELLED', can_cancel: false });
    if (url === '/api/cart') return Response.json(serverCart);
    if (url === '/api/me') return Response.json(profile);
    if (url.startsWith('/api/auth/')) return Response.json(url === '/api/auth/logout' ? { ok: true } : { userId: profile.userId }, { status: url === '/api/auth/signup' ? 201 : 200 });
    if (url.startsWith('/api/tokens/') && init?.method === 'DELETE') return Response.json({ ok: true });
    if (url === '/api/orders') return Response.json([order]);
    if (url === '/api/orders/O1') return Response.json(order);
    if (url === '/api/tokens' && init?.method === 'POST') return Response.json({ token: 'twg_one_time_secret' }, { status: 201 });
    if (url === '/api/tokens') return Response.json([token]);
    return Response.json({ ...cart, items: [], total: 0 });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
async function send() { fireEvent.change(screen.getByLabelText('Message Genie'), { target: { value: 'spicy dosa' } }); fireEvent.click(screen.getByRole('button', { name: 'Send message' })); await waitFor(() => expect(push).toBeTypeOf('function')); }
async function emit(...events: GenieEvent[]) { await act(async () => { events.forEach(e => {
  if (e.type === 'text') savedReply += e.text;
  if (e.type === 'question') savedReply += e.question;
  if (e.type === 'cart') serverCart = e.cart;
  if (e.type === 'preview') serverCart = e.preview;
  if (e.type === 'order' && e.order.status === 'PLACED' && turnBody && typeof turnBody === 'object' && (('action' in turnBody && turnBody.action === 'confirm') || ('text' in turnBody && turnBody.text === 'yes'))) serverCart = { ...cart, items: [], total: 0 };
  push(e);
}); }); }
async function done() { await emit({ type: 'done' });  }

describe('chat', async () => {
  it('restores the waiting preview on reload and sends its confirmation', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (url === '/api/chat' && !init?.method) return Response.json({ messages: [{ role: 'user', text: 'Dosa please' }, { role: 'assistant', text: 'Ready to confirm?' }], options: [], preview: { preview: { ...cart, address: 'MG Road', confirmation_id: 'saved-private', expires_at: new Date(Date.now() + 600000).toISOString(), needs_acknowledgement: false, reasons: [] }, stage: 'first', bill: 'saved-bill' }, cart, order: null });
      return original(url, init);
    });
    await render(<Chat />);
    await screen.findByText('Dosa please');
    fireEvent.click(within(screen.getByRole('region', { name: 'Check your order' })).getByRole('button', { name: /Place order · ₹/ }));
    await waitFor(() => expect(turnBody).toEqual({ action: 'confirm', via: 'typed', bill: 'saved-bill' })); await done();
  });
  it.each([
    { question: 'Your cart has items from Dosa stall. Replace them with Another kitchen?', choices: ['Yes, replace them', 'No, keep my cart'] },
    { question: 'Cancel this order?', choices: ['Yes, cancel it', 'No, keep the order'] },
  ])('restores a pending decision and sends its choice as normal text: $question', async question => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (url === '/api/chat' && !init?.method) return Response.json({ messages: [{ role: 'user', text: 'Please help' }, { role: 'assistant', text: question.question }], options: [], preview: null, question, cart, order: null });
      return original(url, init);
    });
    await render(<Chat />);
    const choice = await screen.findByRole('button', { name: question.choices[0] });
    expect(screen.getAllByText(question.question)).toHaveLength(1);
    fireEvent.click(choice);
    await waitFor(() => expect(turnBody).toEqual({ text: question.choices[0], via: 'typed' }));
    await done();
  });
  it('New chat clears messages while keeping the current cart', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (url === '/api/chat' && !init?.method) return Response.json({ messages: [{ role: 'user', text: 'Previous meal' }], options: [], preview: null, cart, order: null });
      return original(url, init);
    });
    await render(<Chat />); await screen.findByText('Previous meal');
    fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
    await waitFor(() => expect(screen.queryByText('Previous meal')).toBeNull());
    expect(screen.getByRole('link', { name: /View cart, 1 item/ })).toBeTruthy();
    expect(fetch).toHaveBeenCalledWith('/api/chat', expect.objectContaining({ method: 'DELETE' }));
  });

  it('announces arriving sentences as plain text, with no model-created images or links', async () => {
    const { container } = await render(<Chat />);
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
    await render(<Chat />); await send();
    await emit({ type: 'tool_start', id: 'search', label: 'Finding spicy veg food' }, { type: 'tool_end', id: 'search', label: 'Found one match', ok: true, detail: { count: 1 } }, { type: 'options', options: [{ dish, restaurant, eta_minutes: 25, reason: 'Quick and spicy' }] });
    expect(screen.getByText('Found one match')).toBeTruthy();
    fireEvent.click(screen.getByText('Found one match'));
    expect(screen.getByText('1 dish')).toBeTruthy();
    const choose = screen.getByRole('button', { name: /Choose Mysore/ });
    expect((choose as HTMLButtonElement).disabled).toBe(true);
    await done(); fireEvent.click(choose);
    await waitFor(() => expect(turnBody).toEqual({ choose_dish_id: 'D0001', via: 'typed' }));
    await emit({ type: 'cart', cart }, { type: 'preview', bill: 'screen-bill', preview: { ...cart, address: 'MG Road', confirmation_id: 'secret', expires_at: new Date(Date.now() + 600_000).toISOString(), needs_acknowledgement: true, reasons: ['ABOVE_BUDGET'] }, stage: 'second' });
    expect(within(screen.getByRole('region', { name: 'Check your order' })).getByRole('button', { name: 'Yes, order for ₹343' })).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'Check your order' })).getByText(/Tap the button to confirm/)).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'Check your order' })).getByText('No delivery fees or taxes.')).toBeTruthy();
    await done(); fireEvent.click(within(screen.getByRole('region', { name: 'Check your order' })).getByRole('button', { name: 'Yes, order for ₹343' }));
    await waitFor(() => expect(turnBody).toEqual({ action: 'confirm', via: 'typed', bill: 'screen-bill' }));
    await done();
  });
  it('answers a clarification, cancels a preview and labels Basic mode', async () => {
    await render(<Chat />); await send();
    await emit({ type: 'mode', mode: 'basic', model: null }, { type: 'question', question: 'What sounds good?', choices: ['Dosa', 'Rice'] }); await done();
    expect(screen.getByText('Basic mode')).toBeTruthy(); fireEvent.click(screen.getByRole('button', { name: 'Dosa' }));
    await waitFor(() => expect(turnBody).toEqual({ text: 'Dosa', via: 'typed' }));
    await emit({ type: 'preview', bill: 'screen-bill', preview: { ...cart, address: 'MG Road', confirmation_id: 'id', expires_at: new Date(Date.now() + 600_000).toISOString(), needs_acknowledgement: false, reasons: [] }, stage: 'first' }); await done();
    fireEvent.click(within(screen.getByRole('region', { name: 'Check your order' })).getByRole('button', { name: 'Cancel preview' }));
    await waitFor(() => expect(turnBody).toEqual({ action: 'reject', via: 'typed', bill: 'screen-bill' })); await done();
  });
  it('opens a keyboard accessible Genie panel and restores focus on Escape', async () => {
    function Opener() { const { openGenie } = useStore(); return <button onClick={() => openGenie()}>Open Genie</button>; }
    await render(<><Opener /><Chat /></>);
    fireEvent.click(screen.getByRole('button', { name: 'Close Genie' }));
    const button = screen.getByRole('button', { name: 'Open Genie' }); button.focus(); fireEvent.click(button);
    const panel = screen.getByRole('complementary', { name: 'Genie' });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close Genie' }));
    fireEvent.keyDown(panel, { key: 'Escape' });
    expect(screen.queryByRole('complementary', { name: 'Genie' })).toBeNull(); expect(document.activeElement).toBe(button);
  });
  it('tracks a real order through SSE and stops at a terminal status', async () => {
    await render(<Chat />); await send(); await emit({ type: 'order', order }); await done();
    await waitFor(() => expect(FakeEvents.instances.length).toBe(1));
    const events = FakeEvents.instances[0]; expect(events.url).toBe('/api/orders/O1/events');
    await act(async () => events.onmessage?.({ data: JSON.stringify({ ...order, status: 'DELIVERED', can_cancel: false }) }));
    expect(screen.getByText('Delivered')).toBeTruthy(); expect(events.close).toHaveBeenCalled();
    expect(screen.queryByText(/Arriving|Estimated arrival/)).toBeNull();
  });
  it('shows a recoverable error and hides unsupported speech recognition', async () => {
    await render(<Chat />); expect(screen.queryByRole('button', { name: 'Start microphone' })).toBeNull();
    await send(); await emit({ type: 'error', message: 'Try a different dish.' }); await done();
    expect(screen.getByRole('alert').textContent).toContain('Try a different dish.');
    expect((screen.getByLabelText('Message Genie') as HTMLTextAreaElement).value).toBe('spicy dosa');
    expect((screen.getByRole('button', { name: 'Send message' }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.change(screen.getByLabelText('Message Genie'), { target: { value: 'rice' } });
    expect((screen.getByRole('button', { name: 'Send message' }) as HTMLButtonElement).disabled).toBe(false);
  });
});

describe('account pages', async () => {
  it('receives the public credentials from the server page and keeps the return path', async () => {
    await render(await SignInPage({ searchParams: Promise.resolve({ next: '/cart' }) }));
    fireEvent.click(screen.getByRole('button', { name: 'Fill in for me' }));
    expect((screen.getByLabelText('Email') as HTMLInputElement).value).toBe(DEMO_ACCOUNT.email);
    expect((screen.getByLabelText('Password') as HTMLInputElement).value).toBe(DEMO_ACCOUNT.password);
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/cart'));
  });
  it('shows selectable shared credentials and fills both fields without submitting', async () => {
    await render(<Landing demoAccount={demoAccount} next="/cart" />);
    expect(screen.getByRole('heading', { name: 'Sign in' })).toBeTruthy();
    const box = screen.getByRole('region', { name: 'Just looking around? Use the demo account.' });
    expect(within(box).getByText(demoAccount.email).tagName).not.toBe('INPUT');
    expect(within(box).getByText(demoAccount.password).tagName).not.toBe('INPUT');
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'old@example.com' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'old-password' } });
    const calls = vi.mocked(fetch).mock.calls.length;
    fireEvent.click(within(box).getByRole('button', { name: 'Fill in for me' }));
    expect((screen.getByLabelText('Email') as HTMLInputElement).value).toBe(demoAccount.email);
    expect((screen.getByLabelText('Password') as HTMLInputElement).value).toBe(demoAccount.password);
    expect(vi.mocked(fetch).mock.calls).toHaveLength(calls);
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(fetch).toHaveBeenCalledWith('/api/auth/login', expect.objectContaining({ method: 'POST', body: JSON.stringify(demoAccount) })));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/cart'));
  });
  it('switches to account creation and hides the shared credentials until returning to sign in', async () => {
    await render(<Landing demoAccount={demoAccount} next="/cart" />);
    fireEvent.click(screen.getByRole('tab', { name: 'Create account' }));
    expect(screen.getByRole('heading', { name: 'Create account' })).toBeTruthy();
    expect(screen.getByLabelText('Name')).toBeTruthy();
    expect(screen.getByLabelText('Password').getAttribute('autocomplete')).toBe('new-password');
    expect(screen.queryByRole('button', { name: 'Fill in for me' })).toBeNull();
    expect(screen.queryByText(demoAccount.email)).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'Sign in' }));
    expect(screen.getByRole('button', { name: 'Fill in for me' })).toBeTruthy();
    expect(screen.queryByLabelText('Name')).toBeNull();
    expect(screen.getByLabelText('Password').getAttribute('autocomplete')).toBe('current-password');
  });
  it('receives the shared credentials from the server page and preserves its return path', async () => {
    const { default: SignInPage } = await import('@/app/signin/page');
    await render(await SignInPage({ searchParams: Promise.resolve({ next: '/orders' }) }));
    expect(screen.getByText(demoAccount.email)).toBeTruthy();
    expect(screen.getByText(demoAccount.password)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Fill in for me' }));
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/orders'));
  });
  it('edits the profile and shows a new MCP token only until dismissed', async () => {
    await render(<Settings />); await screen.findByDisplayValue('Asha');
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Ash' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(fetch).toHaveBeenCalledWith('/api/me', expect.objectContaining({ method: 'PATCH', body: expect.stringContaining('"name":"Ash"') })));
    fireEvent.change(screen.getByLabelText('App name'), { target: { value: 'Desktop' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create access key' }));
    await screen.findByText('twg_one_time_secret');
    expect(screen.getByLabelText('Claude Desktop setup').textContent).toContain('mcp-remote');
    expect(screen.getByLabelText('MCP Inspector setup').textContent).toContain('@modelcontextprotocol/inspector');
    fireEvent.click(screen.getByRole('button', { name: 'I saved my access key' }));
    expect(screen.queryByText('twg_one_time_secret')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Disconnect Laptop' }));
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(`/api/tokens/${token.id}`, expect.objectContaining({ method: 'DELETE' })));
  });
  it('shows order history and cancels only through the order endpoint', async () => {
    await render(<Orders />); await screen.findByText(/Mysore Masala Dosa/);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel order' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel order' }));
    await waitFor(() => expect(fetch).toHaveBeenCalledWith('/api/orders/O1/cancel', expect.objectContaining({ method: 'POST' })));
  });
});

describe('voice', async () => {
  beforeEach(() => localStorage.setItem('twiggy:voice-consent-v3', 'accepted'));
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
  it('keeps browser dictation for review, supports Hindi, and reads the saved reply after done', async () => {
    spokenLanguage = 'hi-IN';
    vi.stubGlobal('SpeechRecognition', Microphone);
    vi.stubGlobal('SpeechSynthesisUtterance', Utterance);
    let spoken: Utterance | undefined;
    const synthesis = { speaking: false, pending: false, cancel: vi.fn(), speak: vi.fn((value: Utterance) => { spoken = value; synthesis.speaking = true; }) };
    vi.stubGlobal('speechSynthesis', synthesis);
    await render(<Chat />);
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
    expect(spoken).toBeUndefined();
    await done();
    expect(spoken?.lang).toBe('hi-IN');
    expect((screen.getByRole('button', { name: 'Start microphone' }) as HTMLButtonElement).disabled).toBe(false);
    await act(async () => { synthesis.speaking = false; spoken?.onend?.(); });
    fireEvent.click(screen.getByRole('button', { name: 'Start microphone' }));
    expect(Microphone.latest.lang).toBe('hi-IN');
  });
  it('sends a spoken amendment with the bill shown in this tab', async () => {
    vi.stubGlobal('SpeechRecognition', Microphone); await render(<Chat />); await send();
    await emit({ type: 'preview', bill: 'voice-bill', stage: 'first', preview: { ...cart, address: 'MG Road', confirmation_id: 'private', expires_at: new Date(Date.now() + 600000).toISOString(), needs_acknowledgement: false, reasons: [] } }); await done();
    fireEvent.click(screen.getByRole('button', { name: 'Start microphone' }));
    await act(async () => Microphone.latest.onresult?.({ results: [[{ transcript: 'make it two' }]] }));
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await waitFor(() => expect(turnBody).toEqual({ text: 'make it two', via: 'voice', bill: 'voice-bill' })); await done();
  });
  it('reads decision questions aloud while keeping listening off', async () => {
    vi.stubGlobal('SpeechSynthesisUtterance', Utterance);
    const synthesis = { speaking: false, pending: false, cancel: vi.fn(), speak: vi.fn() };
    vi.stubGlobal('speechSynthesis', synthesis);
    await render(<Chat />); fireEvent.click(screen.getByRole('checkbox', { name: 'Read replies aloud' }));
    await send(); await emit({ type: 'question', question: 'Cancel this order?', choices: ['Yes, cancel it', 'No, keep the order'] });
    expect(synthesis.speak).not.toHaveBeenCalled();
    await done();
    expect(synthesis.speak).toHaveBeenCalledWith(expect.objectContaining({ text: 'Cancel this order?' }));
  });
  it('keeps a spoken yes out of the second confirmation and leaves its tap button ready', async () => {
    vi.stubGlobal('SpeechRecognition', Microphone); await render(<Chat />); await send();
    await emit({ type: 'preview', bill: 'screen-bill', stage: 'second', preview: { ...cart, total: 2340, address: 'MG Road', confirmation_id: 'secret', expires_at: new Date(Date.now() + 600000).toISOString(), needs_acknowledgement: true, reasons: ['ABOVE_2000'] } }); await done();
    fireEvent.click(screen.getByRole('button', { name: 'Start microphone' }));
    await act(async () => Microphone.latest.onresult?.({ results: [[{ transcript: 'haan' }]] }));
    const requests = vi.mocked(fetch).mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    expect(screen.getByRole('alert').textContent).toContain('Tap the button');
    expect(vi.mocked(fetch).mock.calls).toHaveLength(requests);
    expect((screen.getByLabelText('Message Genie') as HTMLTextAreaElement).disabled).toBe(false);
    expect((within(screen.getByRole('region', { name: 'Check your order' })).getByRole('button', { name: 'Yes, order for ₹2,340' }) as HTMLButtonElement).disabled).toBe(false);
  });
  it('does not accept a late recognition result after the microphone was stopped', async () => {
    vi.stubGlobal('SpeechRecognition', Microphone); await render(<Chat />);
    fireEvent.click(screen.getByRole('button', { name: 'Start microphone' }));
    const mic = Microphone.latest;
    fireEvent.click(screen.getByRole('button', { name: 'Stop microphone' }));
    await act(async () => mic.onresult?.({ results: [[{ transcript: 'yes' }]] }));
    expect((screen.getByLabelText('Message Genie') as HTMLTextAreaElement).value).toBe('');
    expect(screen.queryByText(/Heard:/)).toBeNull();
  });
});

describe('resilience and keyboard use', async () => {
  it('sends on Enter, locks out duplicate clicks, and clears the server conversation for a new chat', async () => {
    await render(<Chat />);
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
    await render(<Chat />); fireEvent.change(screen.getByLabelText('Message Genie'), { target: { value: 'rice' } });
    fireEvent.keyDown(screen.getByLabelText('Message Genie'), { key: 'Enter', shiftKey: true });
    expect(vi.mocked(fetch).mock.calls.some(([url, init]) => url === '/api/chat' && init?.method === 'POST')).toBe(false);
  });
  it('shows reconnect state and receives named status events without duplicating the order', async () => {
    await render(<Chat />); await send(); await emit({ type: 'order', order }); await done();
    const events = FakeEvents.instances[0];
    await act(async () => events.onerror?.());
    expect(screen.getByText('Reconnecting to order updates…')).toBeTruthy();
    await act(async () => events.dispatchEvent(new MessageEvent('status', { data: JSON.stringify({ ...order, status: 'ACCEPTED' }) })));
    expect(within(screen.getByRole('list', { name: 'Order progress' })).getByText('Accepted')).toBeTruthy();
    expect(screen.getAllByRole('article', { name: 'Order O1' })).toHaveLength(1);
  });
  it('shows a settings load error without enabling an empty profile save', async () => {
    vi.stubGlobal('fetch', async () => new Response('down', { status: 503 }));
    await render(<Settings />); await within(screen.getByRole('region', { name: 'Your details' })).findByRole('alert');
    expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull();
    expect(screen.queryByRole('group', { name: 'Diet' })).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Try again' }).length).toBeGreaterThan(0);
  });
  it('copies setup text through the clipboard and never saves a token in browser storage', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    await render(<Settings />); await screen.findByDisplayValue('Asha');
    fireEvent.change(screen.getByLabelText('App name'), { target: { value: 'Desktop' } }); fireEvent.click(screen.getByRole('button', { name: 'Create access key' }));
    await screen.findByText('twg_one_time_secret'); fireEvent.click(screen.getByRole('button', { name: 'Copy Claude Desktop setup' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(expect.stringContaining('Authorization: Bearer twg_one_time_secret')));
    expect(localStorage.length).toBe(0); expect(sessionStorage.length).toBe(0);
  });
});

describe('development fixture', async () => {
  it('completes a sample search, cart and order without making a server request', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    try {
      const { container } = await render(<Chat mock />);
      fireEvent.click(screen.getByRole('button', { name: /Quick South Indian breakfast/ }));
      const option = await screen.findByRole('button', { name: /Choose Mysore Masala Dosa/ });
      await waitFor(() => expect((option as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(option);
      const preview = await screen.findByRole('region', { name: 'Check your order' });
      const confirm = within(preview).getByRole('button', { name: /Place order · ₹/ });
      await waitFor(() => expect((confirm as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(confirm); await screen.findByText('That’s the sample journey. No real order was sent.');
      expect(container.textContent).not.toMatch(/demo/i);
      expect(vi.mocked(fetch).mock.calls.every(([url]) => url === '/api/me' || url === '/api/cart')).toBe(true); expect(FakeEvents.instances).toHaveLength(0);
    } finally { vi.unstubAllEnvs(); }
  });
});

describe('cart loading', async () => {
  it('keeps the streamed cart when a slower initial cart request finishes late', async () => {
    const existingFetch = fetch;
    let resolveCart: (response: Response) => void = () => {};
    vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => url === '/api/chat' && !init?.method ? new Promise<Response>(resolve => { resolveCart = resolve; }) : existingFetch(url, init)));
    await render(<Chat />); await send(); await emit({ type: 'cart', cart }); await done();
    await act(async () => resolveCart(Response.json({ messages: [], options: [], preview: null, order: null, cart: { ...cart, items: [], total: 0 } })));
    expect(screen.getByRole('link', { name: 'View cart, 1 item' }).textContent).toContain('₹343');
  });
});

describe('chat app feedback', async () => {
  it('keeps the introduction and removes suggestions as soon as the first message is sent', async () => {
    await render(<Chat />);
    expect(screen.getByText("Hi, I'm Genie, Twiggy's AI food assistant. How can I help you today?")).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Light and healthy lunch' })).toBeTruthy();
    await send();
    expect(screen.getByText("Hi, I'm Genie, Twiggy's AI food assistant. How can I help you today?")).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Light and healthy lunch' })).toBeNull();
    await done();
    expect(screen.getByText("Hi, I'm Genie, Twiggy's AI food assistant. How can I help you today?")).toBeTruthy();
  });
  it('shows a waiting message in the conversation before the first server event', async () => {
    await render(<Chat />); await send();
    const log = screen.getByRole('log');
    expect(within(log).getByRole('status').textContent).toContain('Genie is looking');
    await emit({ type: 'tool_start', id: 'search', label: 'Finding dinner' });
    expect(within(log).getByRole('status').textContent).toContain('Genie is looking');
    await done();
    expect(within(log).queryByText(/Genie is looking/)).toBeNull();
  });
  it('explains Basic mode when a basic mode event arrives', async () => {
    await render(<Chat />); await send();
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
    await render(<Chat />); await send();
    await emit({ type: 'preview', bill: 'screen-bill', stage: 'second', preview: { ...cart, total: 2340, address: 'MG Road', confirmation_id: 'secret', expires_at: new Date(Date.now() + 600_000).toISOString(), needs_acknowledgement: true, reasons: [...reasons] } });
    const preview = screen.getByRole('region', { name: 'Check your order' });
    expect(within(preview).getByRole('heading', { name: 'One more yes for ₹2,340' })).toBeTruthy();
    expect(within(preview).getByText(reason)).toBeTruthy();
    expect(within(preview).getByText('Tap the button to confirm. A spoken yes won’t place this order.')).toBeTruthy();
    const confirm = within(preview).getByRole('button', { name: 'Yes, order for ₹2,340' });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    await done(); fireEvent.click(confirm);
    await waitFor(() => expect(turnBody).toEqual({ action: 'confirm', via: 'typed', bill: 'screen-bill' }));
    await done();
  });
  it('preserves the reading position until the user asks for new messages', async () => {
    await render(<Chat />); await send(); await emit({ type: 'text', text: 'First suggestion.' });
    const log = screen.getByRole('log');
    Object.defineProperties(log, { scrollHeight: { configurable: true, value: 1200 }, clientHeight: { configurable: true, value: 400 } });
    log.scrollTop = 100; fireEvent.wheel(log, { deltaY: -100 }); fireEvent.scroll(log);
    await emit({ type: 'text', text: 'A newer suggestion.' });
    expect(log.scrollTop).toBe(100);
    const newest = screen.getByRole('button', { name: 'New messages' });
    fireEvent.click(newest);
    expect(log.scrollTop).toBe(1200);
    expect(screen.queryByRole('button', { name: 'New messages' })).toBeNull();
    await done();
  });
  it('scrolls to incoming messages when the user is already at the bottom', async () => {
    await render(<Chat />); await send();
    const log = screen.getByRole('log');
    Object.defineProperties(log, { scrollHeight: { configurable: true, value: 1200 }, clientHeight: { configurable: true, value: 400 } });
    log.scrollTop = 800; fireEvent.scroll(log);
    await emit({ type: 'text', text: 'Newest suggestion.' });
    expect(log.scrollTop).toBe(1200);
    expect(screen.queryByRole('button', { name: 'New messages' })).toBeNull(); await done();
  });
  it('keeps the conversation confirmation connected to the current preview', async () => {
    await render(<Chat />); await send();
    await emit({ type: 'preview', bill: 'screen-bill', stage: 'first', preview: { ...cart, address: 'MG Road', confirmation_id: 'secret', expires_at: new Date(Date.now() + 600_000).toISOString(), needs_acknowledgement: false, reasons: [] } });
    const cartPanel = screen.getAllByRole('region', { name: 'Check your order' }).at(-1)!;
    const confirm = within(cartPanel).getByRole('button', { name: /Place order · ₹/ });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    await done(); fireEvent.click(confirm);
    await waitFor(() => expect(turnBody).toEqual({ action: 'confirm', via: 'typed', bill: 'screen-bill' })); await done();
    expect((within(cartPanel).getByRole('button', { name: /Place order · ₹/ }) as HTMLButtonElement).disabled).toBe(true);
  });
  it('leaves footer ownership to the root frame', async () => {
    await render(<Chat />); expect(screen.queryByRole('contentinfo')).toBeNull();
  });
});

describe('chat viewport and reading position', async () => {
  it('fits the visual viewport as a phone keyboard opens and cleans up its listeners', async () => {
    const viewport = Object.assign(new EventTarget(), { height: 812, offsetTop: 0, scale: 1 });
    const remove = vi.spyOn(viewport, 'removeEventListener');
    vi.stubGlobal('visualViewport', viewport);
    const { container, unmount } = await render(<Chat />);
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
  it('follows the reply when sending another message while scrolled up', async () => {
    await render(<Chat />); await send(); await emit({ type: 'text', text: 'First reply.' }); await done();
    const log = screen.getByRole('log');
    Object.defineProperties(log, { scrollHeight: { configurable: true, value: 1200 }, clientHeight: { configurable: true, value: 400 } });
    log.scrollTop = 100; fireEvent.wheel(log, { deltaY: -100 }); fireEvent.scroll(log);
    await send();
    expect(log.scrollTop).toBe(1200);
    expect(screen.queryByRole('button', { name: 'New messages' })).toBeNull();
    await done();
  });
});

describe('real account contracts', async () => {
  it('shows no profile or token form until each response arrives', async () => {
    const finishProfiles: ((response: Response) => void)[] = [];
    let finishTokens: (response: Response) => void = () => {};
    vi.stubGlobal('fetch', vi.fn((url: string) => new Promise<Response>(resolve => { if (url === '/api/me') finishProfiles.push(resolve); else if (url === '/api/tokens') finishTokens = resolve; })));
    await render(<Settings />);
    expect(screen.queryByRole('group', { name: 'Diet' })).toBeNull(); expect(screen.queryByLabelText('App name')).toBeNull();
    await act(async () => finishProfiles.forEach(resolve => resolve(Response.json(profile))));
    expect(screen.getByDisplayValue('Asha')).toBeTruthy(); expect(screen.queryByLabelText('App name')).toBeNull();
    await act(async () => finishTokens(Response.json([token])));
    expect(screen.getByLabelText('App name')).toBeTruthy();
  });
  it('retries a failed profile load without offering editable defaults', async () => {
    const fetcher = vi.fn(async (url: string) => url === '/api/me' ? new Response('', { status: 503 }) : Response.json([token]));
    vi.stubGlobal('fetch', fetcher); await render(<Settings />);
    const panel = screen.getByRole('region', { name: 'Your details' });
    await within(panel).findByRole('alert');
    expect(within(panel).queryByRole('group', { name: 'Diet' })).toBeNull(); expect(within(panel).queryByRole('button', { name: 'Save changes' })).toBeNull();
    fetcher.mockImplementation(async (url: string) => Response.json(url === '/api/me' ? profile : [token]));
    fireEvent.click(within(panel).getByRole('button', { name: 'Try again' }));
    await screen.findByDisplayValue('Asha'); expect(screen.getByRole('group', { name: 'Diet' })).toBeTruthy();
  });
  it('hides the token form on failure while leaving a successfully loaded profile usable', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => url === '/api/me' ? Response.json(profile) : new Response('', { status: 503 })));
    await render(<Settings />); await screen.findByDisplayValue('Asha');
    const panel = screen.getByRole('region', { name: 'Connected apps' });
    expect(within(panel).getByRole('alert')).toBeTruthy(); expect(screen.queryByLabelText('App name')).toBeNull();
    expect(within(panel).getByRole('button', { name: 'Try again' })).toBeTruthy();
  });
  it('maps camelCase profile reads to the real PATCH fields without a user id', async () => {
    await render(<Settings />); await screen.findByDisplayValue('Asha');
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    const expected: Omit<SignUpInput, 'email' | 'password'> = { name: 'Asha', diet: 'veg', allergens: ['peanut'], budget: 500, city: 'Bengaluru', address_text: 'MG Road' };
    await waitFor(() => expect(fetch).toHaveBeenCalledWith('/api/me', expect.objectContaining({ method: 'PATCH', body: JSON.stringify(expected) })));
  });
  it('sends signup with the real strict field names', async () => {
    await render(<Landing />); fireEvent.click(screen.getByRole('tab', { name: 'Create account' }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Asha' } });
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'asha@example.com' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'secretpassword' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    fireEvent.change(screen.getByLabelText('Delivery address'), { target: { value: 'MG Road' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }));
    const expected: SignUpInput = { email: 'asha@example.com', password: 'secretpassword', name: 'Asha', diet: 'veg', allergens: [], budget: null, city: 'Bengaluru', address_text: 'MG Road' };
    await waitFor(() => expect(fetch).toHaveBeenCalledWith('/api/auth/signup', expect.objectContaining({ method: 'POST', body: JSON.stringify(expected) })));
  });
  it.each([{ name: 'orders', Component: Orders }, { name: 'settings', Component: Settings }])('redirects a signed-out $name page to the sign-in note', async ({ Component }) => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: { code: 'UNAUTHENTICATED', message: 'Session is invalid.', next_step: 'Log in.' } }, { status: 401 })));
    await render(<Component />); await waitFor(() => expect(replace).toHaveBeenCalledWith(`/signin?next=%2F${Component === Orders ? 'orders' : 'account'}`));
    expect(screen.queryByText(/401/)).toBeNull();
  });
  it('keeps the draft and chat when the session expires mid-chat, with a sign-in link', async () => {
    await render(<Chat />); await send(); await emit({ type: 'text', text: 'Welcome back.' }); await done();
    const original = fetch;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => url === '/api/chat' && init?.method === 'POST' ? Response.json({ error: { code: 'UNAUTHENTICATED', message: 'Expired.', next_step: 'Log in.' } }, { status: 401 }) : original(url, init)));
    fireEvent.change(screen.getByLabelText('Message Genie'), { target: { value: 'Dosa under 300' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    const link = await screen.findByRole('link', { name: /Sign in/ });
    expect(link.getAttribute('href')).toBe('/signin?next=%2F');
    expect(screen.getByRole('alert').textContent).toContain('Your session expired');
    expect((screen.getByLabelText('Message Genie') as HTMLTextAreaElement).value).toBe('Dosa under 300');
    expect((screen.getByLabelText('Message Genie') as HTMLTextAreaElement).disabled).toBe(false);
    expect(screen.getByText('Welcome back.')).toBeTruthy();
    expect(replace).not.toHaveBeenCalled();
  });
  it('uses the singular item label for a one-item cart', async () => {
    await render(<Chat />); await send(); await emit({ type: 'cart', cart }); await done();
    expect(screen.getByRole('link', { name: 'View cart, 1 item' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'View cart, 1 items' })).toBeNull();
  });
});

describe('reply follow behavior', async () => {
  it('does not mistake a layout or programmatic scroll event for the user scrolling up', async () => {
    await render(<Chat />); await send();
    const log = screen.getByRole('log');
    Object.defineProperties(log, { scrollHeight: { configurable: true, value: 1600 }, clientHeight: { configurable: true, value: 400 } });
    log.scrollTop = 100; fireEvent.scroll(log);
    await emit({ type: 'text', text: 'Your next suggestion.' });
    expect(log.scrollTop).toBe(1600);
    expect(screen.queryByRole('button', { name: 'New messages' })).toBeNull(); await done();
  });
  it('follows choosing and confirming, starts tall replies at the top, and fully reveals fitting previews', async () => {
    await render(<Chat />); await send();
    const log = screen.getByRole('log');
    Object.defineProperties(log, { scrollHeight: { configurable: true, value: 2400 }, clientHeight: { configurable: true, value: 400 } });
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this === log) return new DOMRect(0, 0, 335, 400);
      if (this.classList.contains('preview-card')) return new DOMRect(0, 900 - log.scrollTop, 300, 320);
      if (this.classList.contains('order-card')) return new DOMRect(0, 1400 - log.scrollTop, 300, 700);
      if (this.classList.contains('genie-reply')) return new DOMRect(0, 300 - log.scrollTop, 300, 1000);
      return new DOMRect();
    });
    await emit({ type: 'text', text: 'Here are your picks.' }, { type: 'options', options: [{ dish, restaurant, eta_minutes: 25, reason: 'Quick and spicy' }] });
    expect(log.scrollTop).toBe(300); await done();
    log.scrollTop = 100; fireEvent.wheel(log, { deltaY: -100 }); fireEvent.scroll(log);
    fireEvent.click(screen.getByRole('button', { name: /Choose Mysore/ }));
    await waitFor(() => expect(turnBody).toEqual({ choose_dish_id: dish.id, via: 'typed' }));
    await emit({ type: 'preview', bill: 'screen-bill', stage: 'first', preview: { ...cart, address: 'MG Road', confirmation_id: 'secret', expires_at: new Date(Date.now() + 600_000).toISOString(), needs_acknowledgement: false, reasons: [] } });
    expect(log.scrollTop).toBe(820);
    expect(screen.queryByRole('button', { name: 'New messages' })).toBeNull();
    const preview = screen.getByRole('region', { name: 'Check your order' });
    expect(preview.getBoundingClientRect().top).toBeGreaterThanOrEqual(0);
    expect(preview.getBoundingClientRect().bottom).toBeLessThanOrEqual(log.clientHeight);
    await done();
    log.scrollTop = 100; fireEvent.wheel(log, { deltaY: -100 }); fireEvent.scroll(log);
    fireEvent.click(within(preview).getByRole('button', { name: /Place order · ₹/ }));
    await waitFor(() => expect(turnBody).toEqual({ action: 'confirm', via: 'typed', bill: 'screen-bill' }));
    await emit({ type: 'order', order }); await done();
    expect(log.scrollTop).toBe(1400);
    expect(screen.queryByRole('button', { name: 'New messages' })).toBeNull();
  });
  it('pauses following when the reader scrolls up by touch or keyboard', async () => {
    await render(<Chat />); await send();
    const log = screen.getByRole('log');
    Object.defineProperties(log, { scrollHeight: { configurable: true, value: 1200 }, clientHeight: { configurable: true, value: 400 } });
    log.scrollTop = 100;
    fireEvent.touchStart(log, { touches: [{ clientY: 100 }] });
    fireEvent.touchMove(log, { touches: [{ clientY: 160 }] });
    await emit({ type: 'text', text: 'A new suggestion.' });
    expect(log.scrollTop).toBe(100); expect(screen.getByRole('button', { name: 'New messages' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'New messages' }));
    log.scrollTop = 200; fireEvent.keyDown(log, { key: 'PageUp' });
    await emit({ type: 'text', text: 'Another suggestion.' });
    expect(log.scrollTop).toBe(200); await done();
  });
});

it('shows a short sign-in note on the landing page after an unauthorized redirect', async () => {
  await render(<Landing pleaseSignIn />);
  expect(screen.getByText('Please sign in to continue.')).toBeTruthy();
});

it('redirects if cancelling an order discovers an expired session', async () => {
  const original = fetch;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => url.endsWith('/cancel') ? Response.json({ error: { code: 'UNAUTHENTICATED', message: 'Expired.', next_step: 'Log in.' } }, { status: 401 }) : original(url, init)));
  await render(<Orders />); fireEvent.click(await screen.findByRole('button', { name: 'Cancel order' }));
  fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel order' }));
  await waitFor(() => expect(replace).toHaveBeenCalledWith('/signin?next=%2Forders'));
});

it('keeps the composer hint short and grows typed text to a bounded multiline box', async () => {
  await render(<Chat />);
  const input = screen.getByLabelText('Message Genie') as HTMLTextAreaElement;
  expect(input.placeholder).toBe('Ask Genie…');
  Object.defineProperty(input, 'scrollHeight', { configurable: true, get: () => input.value.length > 30 ? 300 : 44 });
  fireEvent.change(input, { target: { value: 'A longer craving with enough words to wrap onto several lines' } });
  expect(parseFloat(input.style.height)).toBeGreaterThan(44);
  expect(parseFloat(input.style.height)).toBeLessThanOrEqual(140);
  expect(input.style.overflowY).toBe('auto');
  fireEvent.change(input, { target: { value: 'Dosa' } });
  expect(parseFloat(input.style.height)).toBe(44);
});

it('handles nullable token labels and leaves revoked tokens out of active connections', async () => {
  const original = fetch;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => url === '/api/tokens' ? Response.json([
    { ...token, label: null },
    { ...token, id: 'adfc4082-a714-4f63-adf1-0265d466bd9d', label: 'Old connection', revoked_at: '2026-12-24T00:00:00Z' },
  ]) : original(url, init)));
  await render(<Settings />);
  expect(await screen.findByRole('button', { name: 'Disconnect app' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Disconnect Old connection' })).toBeNull();
});


describe('plain tool details', async () => {
  it.each([
    { detail: { count: 13, private: 'never show me' }, expected: '13 dishes' },
    { detail: { items: 1, total: 138 }, expected: '1 item, ₹138' },
    { detail: { items: 2, total: 2340 }, expected: '2 items, ₹2,340' },
    { detail: { status: 'PLACED' }, expected: 'Placed' },
    { detail: { code: 'RESTAURANT_CLOSED' }, expected: 'This restaurant is closed.' },
  ])('describes known fields in plain words: $expected', async ({ detail, expected }) => {
    const { container } = await render(<ChatMessage message={{ id: 1, turn: 1, event: { type: 'tool_end', id: 'check', label: 'Checked', ok: true, detail } }} disabled={false} onSend={vi.fn()} />);
    fireEvent.click(screen.getByText('Checked'));
    expect(screen.getByText(expected)).toBeTruthy();
    expect(container.textContent).not.toContain('never show me');
    expect(container.querySelector('pre')).toBeNull();
  });
  it.each([{}, { unknown: 'never show me' }, { count: '13', status: 'PRIVATE_STATUS', code: 'PRIVATE_CODE' }, null])('offers no expansion for useless details: %j', async detail => {
    const { container } = await render(<ChatMessage message={{ id: 1, turn: 1, event: { type: 'tool_end', id: 'check', label: 'Checked', ok: true, detail } }} disabled={false} onSend={vi.fn()} />);
    expect(screen.getByText('Checked')).toBeTruthy();
    expect(container.querySelector('details')).toBeNull();
    expect(container.textContent).not.toMatch(/never show me|PRIVATE/);
  });
});

it('provides a compact sign-in page and places the sign-in note before the form', async () => {
  const { container } = await render(<Landing pleaseSignIn />);
  expect(screen.getByRole('heading', { name: 'Sign in' })).toBeTruthy();
  expect(container.querySelector('.welcome-board')).toBeNull();
  const note = screen.getByText('Please sign in to continue.');
  const email = screen.getByLabelText('Email');
  expect(note.compareDocumentPosition(email) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it('shortens order ids accessibly and keeps the full id available', async () => {
  const full: OrderOut = { ...order, id: 'f3388d7c-f917-4eab-98f3-7e2d8914b225' };
  const original = fetch;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => url === '/api/orders' ? Response.json([full]) : original(url, init)));
  await render(<Orders />);
  const card = await screen.findByRole('article', { name: 'Order f3388d' });
  expect(within(card).getByText('Order f3388d').getAttribute('title')).toBe(full.id);
  expect(card.textContent).not.toContain(full.id);
});

it('shows the MCP address and copies it before a token is created', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  await render(<Settings />);
  const copy = await screen.findByRole('button', { name: 'Copy connection address' });
  expect(screen.getByText(`${window.location.origin}/mcp`)).toBeTruthy();
  expect(screen.getByText('Paste the access key when your app asks for a bearer token.')).toBeTruthy();
  fireEvent.click(copy);
  await waitFor(() => expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/mcp`));
  expect(screen.queryByRole('button', { name: 'Copy access key' })).toBeNull();
});

it('subdues earlier options while leaving still-offered dishes usable', async () => {
  await render(<Chat />); await send();
  await emit({ type: 'options', options: [{ dish, restaurant, eta_minutes: 25, reason: 'Quick and spicy' }] }); await done();
  const choose = screen.getByRole('button', { name: /Choose Mysore/ }) as HTMLButtonElement;
  fireEvent.click(choose);
  await emit({ type: 'preview', bill: 'screen-bill', stage: 'first', preview: { ...cart, address: 'MG Road', confirmation_id: 'secret', expires_at: new Date(Date.now() + 600000).toISOString(), needs_acknowledgement: false, reasons: [] } }); await done();
  expect(choose.closest('.option-list')?.classList.contains('previous-options')).toBe(true);
  expect(choose.disabled).toBe(false);
  fireEvent.click(choose);
  await waitFor(() => expect(turnBody).toEqual({ choose_dish_id: dish.id, via: 'typed' }));
  await emit({ type: 'error', message: 'That dish was not offered in this chat. Choose one of the shown options.' }); await done();
  expect(screen.getByRole('alert').textContent).toContain('That pick is no longer available');
  expect(choose.disabled).toBe(true);
  expect((screen.getByLabelText('Message Genie') as HTMLTextAreaElement).disabled).toBe(false);
});

it('disables old dishes that are absent from the latest offered options', async () => {
  await render(<Chat />); await send();
  await emit({ type: 'options', options: [{ dish, restaurant, eta_minutes: 25, reason: 'Quick and spicy' }] }); await done();
  await send();
  await emit({ type: 'options', options: [{ dish: { ...dish, id: 'D0002', name: 'Plain dosa' }, restaurant, eta_minutes: 25, reason: 'Mild' }] }); await done();
  expect((screen.getByRole('button', { name: /Choose Mysore/ }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole('button', { name: /Choose Plain/ }) as HTMLButtonElement).disabled).toBe(false);
});

it('shows a busy reply clearly and lets the user retry their draft', async () => {
  await render(<Chat />); await send();
  await emit({ type: 'error', message: 'I’m still finishing your last message. Please wait a moment and try again.' }); await done();
  expect(screen.getByRole('alert').textContent).toContain('still finishing your last message');
  expect((screen.getByLabelText('Message Genie') as HTMLTextAreaElement).value).toBe('spicy dosa');
  expect((screen.getByRole('button', { name: 'Send message' }) as HTMLButtonElement).disabled).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
  await emit({ type: 'text', text: 'Ready now.' }); await done();
  expect(screen.getByText('Ready now.')).toBeTruthy();
});

it('retains a partial reply and draft after a lost connection, then accepts another turn', async () => {
  const original = fetch;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => url === '/api/chat' && init?.method === 'POST'
    ? new Response(new ReadableStream({ start(controller) {
      controller.enqueue(new TextEncoder().encode('data: {"type":"text","text":"Checking your options."}\n\n'));
      controller.close();
    } })) : original(url, init)));
  await render(<Chat />);
  fireEvent.change(screen.getByLabelText('Message Genie'), { target: { value: 'Dosa please' } }); fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
  expect((await screen.findByRole('alert')).textContent).toContain('reply was interrupted');
  expect(screen.getByText('Checking your options.')).toBeTruthy();
  expect((screen.getByLabelText('Message Genie') as HTMLTextAreaElement).value).toBe('Dosa please');
  vi.stubGlobal('fetch', original);
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
  await waitFor(() => expect(push).toBeTypeOf('function'));
  await emit({ type: 'text', text: 'Connected again.' }); await done();
  expect(screen.getByText('Connected again.')).toBeTruthy();
});

it('requires the second confirmation button even when a typed yes is sent', async () => {
  await render(<Chat />); await send();
  await emit({ type: 'preview', bill: 'screen-bill', stage: 'second', preview: { ...cart, total: 2340, address: 'MG Road', confirmation_id: 'secret', expires_at: new Date(Date.now() + 600000).toISOString(), needs_acknowledgement: true, reasons: ['ABOVE_2000'] } }); await done();
  const requests = vi.mocked(fetch).mock.calls.length;
  fireEvent.change(screen.getByLabelText('Message Genie'), { target: { value: 'yes' } }); fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
  expect(screen.getByRole('alert').textContent).toContain('Tap the button');
  expect(vi.mocked(fetch).mock.calls).toHaveLength(requests);
  fireEvent.click(within(screen.getByRole('region', { name: 'Check your order' })).getByRole('button', { name: 'Yes, order for ₹2,340' }));
  await waitFor(() => expect(turnBody).toEqual({ action: 'confirm', via: 'typed', bill: 'screen-bill' })); await done();
});


it('explains a network failure halfway through a reply without exposing the browser error', async () => {
  let disconnect!: () => void;
  const original = fetch;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => url === '/api/chat' && init?.method === 'POST'
    ? new Response(new ReadableStream({ start(controller) {
      controller.enqueue(new TextEncoder().encode('data: {"type":"text","text":"Here is the first part."}\n\n'));
      disconnect = () => controller.error(new TypeError('terminated'));
    } })) : original(url, init)));
  await render(<Chat />);
  fireEvent.change(screen.getByLabelText('Message Genie'), { target: { value: 'Dosa please' } }); fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
  await screen.findByText('Here is the first part.');
  await act(async () => disconnect());
  expect((await screen.findByRole('alert')).textContent).toContain('lost the connection');
  expect(screen.getByRole('alert').textContent).toContain('Check your cart');
  expect(screen.getByRole('alert').textContent).not.toContain('terminated');
  expect((screen.getByLabelText('Message Genie') as HTMLTextAreaElement).value).toBe('Dosa please');
  expect((screen.getByRole('button', { name: 'Send message' }) as HTMLButtonElement).disabled).toBe(false);
});

it('also preserves an unsent draft when choosing a dish discovers an expired session', async () => {
  await render(<Chat />); await send();
  await emit({ type: 'options', options: [{ dish, restaurant, eta_minutes: 25, reason: 'Quick and spicy' }] }); await done();
  const original = fetch;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => url === '/api/chat' && init?.method === 'POST' ? Response.json({ error: { code: 'UNAUTHENTICATED', message: 'Expired.', next_step: 'Log in.' } }, { status: 401 }) : original(url, init)));
  fireEvent.change(screen.getByLabelText('Message Genie'), { target: { value: 'Can it be less spicy?' } });
  fireEvent.click(screen.getByRole('button', { name: /Choose Mysore/ }));
  await screen.findByRole('link', { name: /Sign in/ });
  expect((screen.getByLabelText('Message Genie') as HTMLTextAreaElement).value).toBe('Can it be less spicy?');
  expect(replace).not.toHaveBeenCalled();
});

it('keeps a chat draft when background order tracking discovers an expired session', async () => {
  await render(<Chat />); await send(); await emit({ type: 'order', order }); await done();
  await waitFor(() => expect(FakeEvents.instances).toHaveLength(1));
  fireEvent.change(screen.getByLabelText('Message Genie'), { target: { value: 'Something for tomorrow' } });
  const original = fetch;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => url === '/api/orders/O1' ? Response.json({ error: { code: 'UNAUTHENTICATED', message: 'Expired.', next_step: 'Log in.' } }, { status: 401 }) : original(url, init)));
  await act(async () => FakeEvents.instances[0].onerror?.());
  expect(await screen.findByRole('link', { name: /Sign in/ })).toBeTruthy();
  expect((screen.getByLabelText('Message Genie') as HTMLTextAreaElement).value).toBe('Something for tomorrow');
  expect(replace).not.toHaveBeenCalled();
});

it('keeps a chat draft if starting a new chat finds an expired session', async () => {
  await render(<Chat />); await send(); await emit({ type: 'text', text: 'Your existing chat.' }); await done();
  fireEvent.change(screen.getByLabelText('Message Genie'), { target: { value: 'A draft to keep' } });
  const original = fetch;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => url === '/api/chat' && init?.method === 'DELETE' ? Response.json({ error: { code: 'UNAUTHENTICATED', message: 'Expired.', next_step: 'Log in.' } }, { status: 401 }) : original(url, init)));
  fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
  expect(await screen.findByRole('link', { name: /Sign in/ })).toBeTruthy();
  expect((screen.getByLabelText('Message Genie') as HTMLTextAreaElement).value).toBe('A draft to keep');
  expect(screen.getByText('Your existing chat.')).toBeTruthy();
  expect(replace).not.toHaveBeenCalled();
});

it('keeps a second confirmation ready for a tap after the server reports a busy conversation', async () => {
  await render(<Chat />); await send();
  await emit({ type: 'preview', bill: 'screen-bill', stage: 'second', preview: { ...cart, total: 2340, address: 'MG Road', confirmation_id: 'secret', expires_at: new Date(Date.now() + 600000).toISOString(), needs_acknowledgement: true, reasons: ['ABOVE_2000'] } }); await done();
  const confirm = within(screen.getByRole('region', { name: 'Check your order' })).getByRole('button', { name: 'Yes, order for ₹2,340' }) as HTMLButtonElement;
  fireEvent.click(confirm);
  await emit({ type: 'error', message: 'I’m still finishing your last message. Please wait a moment and try again.' }); await done();
  expect(confirm.disabled).toBe(false);
  const requests = vi.mocked(fetch).mock.calls.length;
  fireEvent.change(screen.getByLabelText('Message Genie'), { target: { value: 'yes' } }); fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
  expect(screen.getByRole('alert').textContent).toContain('Tap the button');
  expect(vi.mocked(fetch).mock.calls).toHaveLength(requests);
  fireEvent.click(confirm);
  await waitFor(() => expect(turnBody).toEqual({ action: 'confirm', via: 'typed', bill: 'screen-bill' })); await done();
});


describe('bill binding and order cart state', async () => {
  const preview = (bill = 'bill-one', stage: 'first' | 'second' = 'first'): Extract<GenieEvent, { type: 'preview' }> => ({
    type: 'preview', bill, stage,
    preview: { ...cart, address: 'MG Road', confirmation_id: 'private', expires_at: new Date(Date.now() + 600000).toISOString(), needs_acknowledgement: stage === 'second', reasons: [] },
  });
  it('sends the latest displayed bill with typed amendments, then omits it without a preview', async () => {
    await render(<Chat />); await send(); await emit(preview()); await done();
    fireEvent.change(screen.getByLabelText('Message Genie'), { target: { value: 'make it two' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await waitFor(() => expect(turnBody).toEqual({ text: 'make it two', via: 'typed', bill: 'bill-one' }));
    await emit({ type: 'text', text: 'What else?' }); await done();
    await send();
    expect(turnBody).toEqual({ text: 'spicy dosa', via: 'typed' }); await done();
  });
  it('disables an older card even if two previews arrive in the same turn', async () => {
    await render(<Chat />); await send(); await emit(preview('old'), preview('fresh')); await done();
    const cards = screen.getAllByRole('region', { name: 'Check your order' });
    expect((within(cards[0]).getByRole('button', { name: /Place order · ₹/ }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(cards[1]).getByRole('button', { name: /Place order · ₹/ }));
    await waitFor(() => expect(turnBody).toEqual({ action: 'confirm', via: 'typed', bill: 'fresh' })); await done();
  });
  it('uses the refreshed stage code after a stale card is rejected by the server', async () => {
    await render(<Chat />); await send(); await emit(preview()); await done();
    const old = screen.getByRole('region', { name: 'Check your order' });
    fireEvent.click(within(old).getByRole('button', { name: /Place order · ₹/ }));
    await emit({ type: 'text', text: 'Please check the fresh bill.' }, preview('stage-two', 'second')); await done();
    expect((within(old).getByRole('button', { name: /Place order · ₹/ }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(screen.getAllByRole('region', { name: 'Check your order' }).at(-1)!).getByRole('button', { name: 'Yes, order for ₹343' }));
    await waitFor(() => expect(turnBody).toEqual({ action: 'confirm', via: 'typed', bill: 'stage-two' })); await done();
  });
  it('sends the card code for a conversation rejection', async () => {
    await render(<Chat />); await send(); await emit(preview()); await done();
    fireEvent.click(within(screen.getByRole('region', { name: 'Check your order' })).getByRole('button', { name: 'Cancel preview' }));
    await waitFor(() => expect(turnBody).toEqual({ action: 'reject', via: 'typed', bill: 'bill-one' })); await done();
  });
  it.each(['PLACED', 'CANCELLED'] as const)('keeps a populated cart when an old order is %s', async status => {
    await render(<Chat />); await send(); await emit({ type: 'cart', cart }, { type: 'order', order: { ...order, status } }); await done();
    expect(screen.getByRole('link', { name: 'View cart, 1 item' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'View cart, 1 item' }).textContent).toContain('₹343');
    await send(); await emit({ type: 'cart', cart: { ...cart, items: [], total: 0 } }, { type: 'order', order }); await done();
    expect(screen.queryByRole('link', { name: /View cart,/ })).toBeNull();
  });
  it.each(['button', 'typed'] as const)('clears a newly placed order after a %s confirmation', async method => {
    await render(<Chat />); await send(); await emit(preview()); await done();
    if (method === 'button') fireEvent.click(within(screen.getByRole('region', { name: 'Check your order' })).getByRole('button', { name: /Place order · ₹/ }));
    else {
      fireEvent.change(screen.getByLabelText('Message Genie'), { target: { value: 'yes' } });
      fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    }
    await emit({ type: 'order', order }); await done();
    expect(screen.queryByRole('link', { name: /View cart,/ })).toBeNull();
  });
  it('keeps the cart when a displayed bill is followed by a tracking request', async () => {
    await render(<Chat />); await send(); await emit(preview()); await done();
    fireEvent.change(screen.getByLabelText('Message Genie'), { target: { value: 'track my order' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await emit({ type: 'order', order }); await done();
    expect(screen.getByRole('link', { name: 'View cart, 1 item' })).toBeTruthy();
  });
});


it('does not restore actionable confirmation controls from a saved preview without a bill', async () => {
  const original = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (url, init) => {
    if (url === '/api/chat' && !init?.method) return Response.json({ messages: [{ role: 'user', text: 'Legacy saved chat' }], options: [], question: null, preview: { stage: 'first', preview: { ...cart, address: 'MG Road', confirmation_id: 'private', expires_at: '2099-01-01T00:00:00Z', needs_acknowledgement: false, reasons: [] } }, cart, order: null });
    return original(url, init);
  });
  await render(<Chat />); await screen.findByText('Legacy saved chat');
  expect(screen.queryByRole('button', { name: /Place order · ₹/ })).toBeNull();
  await send(); expect(turnBody).toEqual({ text: 'spicy dosa', via: 'typed' }); await done();
});
