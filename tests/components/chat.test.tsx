// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import Chat from '@/components/chat';
import { StoreProvider, useStore } from '@/components/store';
import type { GenieEvent } from '@/genie/events';
import { cart, order, profile } from './fixtures';
import { installDialogSupport } from './dialog-support';

vi.mock('next/navigation', () => ({ usePathname: () => '/', useRouter: () => ({ replace: vi.fn() }) }));

class Microphone {
  static latest: Microphone;
  lang = ''; interimResults = false; continuous = false;
  onresult: ((event: { results: { transcript: string }[][] }) => void) | null = null;
  onerror: ((event: { error: string }) => void) | null = null;
  onend: (() => void) | null = null;
  start = vi.fn();
  abort = vi.fn();
  constructor() { Microphone.latest = this; }
}
class Utterance {
  lang = ''; onend: (() => void) | null = null; onerror: (() => void) | null = null;
  constructor(public text: string) {}
}
let emit: (event: GenieEvent) => void;
let streamSignal: AbortSignal | null | undefined;
const synthesis = {
  speaking: false, pending: false,
  speak: vi.fn<(utterance: Utterance) => void>(() => { synthesis.speaking = true; }),
  cancel: vi.fn(() => { synthesis.speaking = false; synthesis.pending = false; }),
};
function Controls() {
  const { openGenie, closeGenie } = useStore();
  return <><button onClick={() => openGenie()}>Open panel</button><button onClick={closeGenie}>Close elsewhere</button></>;
}
async function mount() {
  render(<StoreProvider><Controls /><Chat /></StoreProvider>);
  fireEvent.click(screen.getByRole('button', { name: 'Open panel' }));
  await screen.findByRole('textbox', { name: 'Message Genie' });
}
async function send() {
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Dosa please' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
  await waitFor(() => expect(emit).toBeTypeOf('function'));
}
async function reply(...events: GenieEvent[]) { await act(async () => events.forEach(event => emit(event))); }
const routes = ['close button', 'Escape', 'another component', 'phone cart link'] as const;
function close(route: typeof routes[number]) {
  if (route === 'Escape') fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' });
  else if (route === 'another component') fireEvent.click(screen.getByRole('button', { name: 'Close elsewhere' }));
  else if (route === 'phone cart link') {
    // Observe the panel close without asking jsdom to navigate.
    const link = screen.getByRole('link', { name: /View cart,/ });
    link.addEventListener('click', event => event.preventDefault());
    fireEvent.click(link);
  } else fireEvent.click(screen.getByRole('button', { name: 'Close Genie' }));
}
beforeEach(() => {
  installDialogSupport();
  localStorage.setItem('twiggy:voice-consent', 'accepted');
  vi.clearAllMocks(); synthesis.speaking = false; synthesis.pending = false;
  emit = undefined!; streamSignal = undefined;
  vi.stubGlobal('SpeechRecognition', Microphone);
  vi.stubGlobal('SpeechSynthesisUtterance', Utterance);
  vi.stubGlobal('speechSynthesis', synthesis);
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/voice/speak') return Response.json({ text: 'First sentence.', language: 'en-IN' });
    if (url === '/api/me') return Response.json(profile);
    if (url === '/api/cart') return Response.json(cart);
    if (url === '/api/chat' && init?.method === 'POST') {
      streamSignal = init.signal;
      return new Response(new ReadableStream({ start(controller) {
        emit = event => controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));
      } }));
    }
    if (url === '/api/chat') return Response.json({ messages: [], options: [], question: null, preview: null, order: null, cart });
    throw new Error(`Unexpected fetch: ${url}`);
  }));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it.each([
  ['Something spicy under ₹300', 'mysore-masala-dosa'],
  ['Quick South Indian breakfast', 'idli-sambar'],
  ['Light and healthy lunch', 'quinoa-salad'],
  ['Sweet after dinner', 'gulab-jamun'],
])('sends the suggestion text from the %s photo card', async (text, photo) => {
  await mount();
  expect(screen.getByText('Speaks English, हिन्दी and Hinglish')).toBeTruthy();
  const suggestion = screen.getByRole('button', { name: text });
  expect(suggestion.querySelector('img')?.getAttribute('src')).toBe(`/food/${photo}-800.webp`);
  fireEvent.click(suggestion);
  await waitFor(() => expect(emit).toBeTypeOf('function'));
  const request = vi.mocked(fetch).mock.calls.find(([url, init]) => url === '/api/chat' && init?.method === 'POST');
  expect(JSON.parse(request![1]!.body as string)).toEqual({ text, via: 'typed' });
  expect(screen.getByRole('log').textContent).toContain(text);
  await reply({ type: 'done' });
});

it('answers no and closes only the order cancellation dialog on the first Escape, then closes Genie on the second', async () => {
  class Events extends EventTarget { close = vi.fn(); }
  vi.stubGlobal('EventSource', Events);
  await mount(); await send();
  await reply({ type: 'order', order }, { type: 'done' });
  const opener = await screen.findByRole('button', { name: 'Cancel order' });
  fireEvent.click(opener);
  const dialog = await screen.findByRole('dialog', { name: 'Cancel order?' });
  fireEvent.keyDown(within(dialog).getByRole('button', { name: 'Keep order' }), { key: 'Escape' });
  expect(screen.queryByRole('dialog', { hidden: true })).toBeNull();
  expect(screen.getByRole('complementary', { name: 'Genie' })).toBeTruthy();
  expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).endsWith('/cancel'))).toBe(false);
  await waitFor(() => expect(document.activeElement).toBe(opener));
  fireEvent.keyDown(opener, { key: 'Escape' });
  expect(screen.queryByRole('complementary', { name: 'Genie' })).toBeNull();
  // Asking again proves Escape resolved the pending question as "no".
  fireEvent.click(screen.getByRole('button', { name: 'Open panel' }));
  fireEvent.click(opener);
  fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Keep order' }));
  await waitFor(() => expect(document.activeElement).toBe(opener));
});

it.each(routes)('stops the microphone via %s, ignores its late result, and keeps the typed draft', async route => {
  await mount();
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'My unsent draft' } });
  fireEvent.click(screen.getByRole('button', { name: 'Start microphone' }));
  const mic = Microphone.latest;
  expect(mic.start).toHaveBeenCalledOnce();
  close(route);
  expect(mic.abort).toHaveBeenCalledOnce();
  await act(async () => mic.onresult?.({ results: [[{ transcript: 'late private words' }]] }));
  fireEvent.click(screen.getByRole('button', { name: 'Open panel' }));
  await act(async () => mic.onresult?.({ results: [[{ transcript: 'late words after reopening' }]] }));
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('My unsent draft');
  expect(screen.queryByText(/Heard:/)).toBeNull();
  expect(screen.queryByText(/Listening…/)).toBeNull();
  expect(screen.getByRole('button', { name: 'Start microphone' }).getAttribute('aria-pressed')).toBe('false');
});

it('stops the microphone when the page becomes hidden and ignores a late result', async () => {
  await mount();
  fireEvent.click(screen.getByRole('button', { name: 'Start microphone' }));
  const mic = Microphone.latest;
  vi.mocked(Object.getOwnPropertyDescriptor(document, 'visibilityState')!.get!).mockReturnValue('hidden');
  fireEvent(document, new Event('visibilitychange'));
  expect(mic.abort).toHaveBeenCalledOnce();
  await act(async () => mic.onresult?.({ results: [[{ transcript: 'hidden words' }]] }));
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('');
  expect(screen.queryByText(/Listening…/)).toBeNull();
});

it.each(routes)('stops completed reply speech via %s and ignores late playback completion', async route => {
  await mount();
  fireEvent.click(screen.getByText('Voice settings'));
  fireEvent.click(screen.getByRole('checkbox', { name: 'Read replies aloud' }));
  await send();
  await reply({ type: 'text', text: 'First sentence.' });
  expect(synthesis.speak).not.toHaveBeenCalled();
  await reply({ type: 'done' });
  expect(synthesis.speak).toHaveBeenCalledOnce();
  const spoken = synthesis.speak.mock.calls[0][0];
  synthesis.cancel.mockClear();
  close(route);
  expect(synthesis.cancel).toHaveBeenCalledOnce();
  expect(screen.queryByText(/Genie is speaking/)).toBeNull();
  expect(streamSignal?.aborted).toBe(false);
  // Browsers may dispatch the cancelled utterance's completion callback late.
  await act(async () => spoken.onend?.());
  expect(synthesis.speak).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('button', { name: 'Open panel' }));
  expect(screen.getByText('Dosa please')).toBeTruthy();
  expect(screen.getByText('First sentence.')).toBeTruthy();
  expect(screen.queryByText(/Genie is speaking/)).toBeNull();
  expect((screen.getByRole('button', { name: 'Start microphone' }) as HTMLButtonElement).disabled).toBe(false);
});

it.each(routes)('keeps a typed turn streaming after %s without reading its hidden reply', async route => {
  await mount();
  fireEvent.click(screen.getByText('Voice settings'));
  fireEvent.click(screen.getByRole('checkbox', { name: 'Read replies aloud' }));
  await send();
  await reply({ type: 'text', text: 'First sentence.' });
  close(route);
  expect(streamSignal?.aborted).toBe(false);
  await reply({ type: 'text', text: 'Finished while closed.' }, { type: 'question', question: 'Anything else?', choices: ['Yes', 'No'] }, { type: 'done' });
  expect(synthesis.speak).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Open panel' }));
  expect(screen.getByText('Dosa please')).toBeTruthy();
  expect(screen.getByText('First sentence.')).toBeTruthy();
  expect(screen.getByText('Finished while closed.')).toBeTruthy();
  expect(screen.getByText('Anything else?')).toBeTruthy();
});
