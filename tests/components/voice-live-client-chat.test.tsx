// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen, within } from '@testing-library/react';
import Chat from '@/components/chat';
import useVoice from '@/components/use-voice';
import { StoreProvider, useStore } from '@/components/store';
import type { GenieEvent } from '@/genie/events';
import type { LiveVoiceAudio } from '@/lib/voice-live-audio';
import { cart, dish, order, profile, restaurant } from './fixtures';
import { installDialogSupport } from './dialog-support';

const audio = vi.hoisted(() => ({ start: vi.fn(), stop: vi.fn(), mute: vi.fn(), play: vi.fn(), clear: vi.fn(), drained: vi.fn(async () => {}), wait: vi.fn(async () => {}), stopWait: vi.fn() }));
const recorder = vi.hoisted(() => ({ record: vi.fn(() => new Promise(() => {})), finish: vi.fn(), stop: vi.fn() }));
vi.mock('@/lib/voice-live-audio', () => ({ createLiveVoiceAudio: () => audio, liveAudioAvailable: () => true }));
vi.mock('@/lib/voice-recorder', async original => ({ ...await original<typeof import('@/lib/voice-recorder')>(), createVoiceRecorder: () => recorder }));
vi.mock('next/navigation', () => ({ usePathname: () => '/', useRouter: () => ({ replace: vi.fn() }) }));
class Socket {
  static latest: Socket;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null; onclose: (() => void) | null = null;
  sent: unknown[] = [];
  close = vi.fn();
  constructor() { Socket.latest = this; }
  send(text: string) { this.sent.push(JSON.parse(text)); }
  receive(value: object) { this.onmessage?.({ data: JSON.stringify(value) }); }
}
let emit: (event: GenieEvent) => void;
let mic: Parameters<LiveVoiceAudio['start']>[0];
let liveStatus: number, spoken: string;
let signal: AbortSignal | null | undefined;
function Controls() { const { openGenie, closeGenie } = useStore(); return <><button onClick={() => openGenie()}>Open</button><button onClick={closeGenie}>Close elsewhere</button></>; }
async function flush(ms = 0) { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); }
async function mount() {
  await act(async () => { render(<StoreProvider><Controls /><Chat /></StoreProvider>); });
  fireEvent.click(screen.getByRole('button', { name: 'Open' })); await flush();
}
async function start(complete = true) {
  fireEvent.click(screen.getByRole('button', { name: 'Start microphone' }));
  fireEvent.click(screen.getByRole('button', { name: 'Start' })); await flush();
  if (liveStatus === 200) {
    Socket.latest.onopen?.();
    if (complete) { Socket.latest.receive({ setupComplete: {} }); await flush(); }
  }
}
async function content(value: object) { Socket.latest.receive({ serverContent: value }); await flush(); }
async function ask(text: string, args = text, id = text) {
  mic.onAudio('AAA=', .3);
  await content({ inputTranscription: { text } });
  Socket.latest.receive({ toolCall: { functionCalls: [{ id, name: 'ask_genie', args: { text: args } }] } }); await flush();
}
async function reply(text: string, ...events: GenieEvent[]) {
  spoken = text;
  await act(async () => { [...events, { type: 'text', text }, { type: 'done' }].forEach(event => emit(event as GenieEvent)); });
  await flush();
}
async function read(text: string) {
  await content({ outputTranscription: { text }, modelTurn: { parts: [{ inlineData: { data: 'AAA=' } }] } });
  await content({ turnComplete: true });
}
function sent() { return vi.mocked(fetch).mock.calls.filter(([url, init]) => url === '/api/chat' && init?.method === 'POST').map(([, init]) => JSON.parse(init!.body as string)); }
function preview(bill = 'bill-A'): Extract<GenieEvent, { type: 'preview' }> {
  return { type: 'preview', stage: 'first', bill, preview: { ...cart, address: 'MG Road', confirmation_id: 'private', expires_at: new Date(Date.now() + 600000).toISOString(), needs_acknowledgement: false, reasons: [] } };
}
beforeEach(() => {
  installDialogSupport(); localStorage.clear(); vi.clearAllMocks(); vi.useFakeTimers(); liveStatus = 200; spoken = 'Checked reply'; signal = undefined;
  audio.start.mockImplementation(async callbacks => { mic = callbacks; });
  vi.stubGlobal('WebSocket', Socket);
  vi.stubGlobal('AudioContext', class { state = 'running'; });
  vi.stubGlobal('MediaRecorder', class { static isTypeSupported() { return true; } });
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: vi.fn() } });
  vi.stubGlobal('EventSource', class extends EventTarget { close() {} });
  vi.stubGlobal('matchMedia', () => ({ matches: false })); vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/me') return Response.json(profile);
    if (url === '/api/cart') return Response.json(cart);
    if (url.startsWith('/api/voice/live')) return Response.json(liveStatus === 200 ? { token: 't', model: 'm', url: 'wss://live.example', expires_in: 60 } : {}, { status: liveStatus });
    if (url === '/api/voice/reply') return Response.json({ text: spoken, language: 'en-IN' });
    if (url === '/api/chat' && init?.method === 'POST') {
      signal = init.signal;
      return new Response(new ReadableStream({ start(controller) { emit = event => controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`)); } }));
    }
    if (url === '/api/chat' && init?.method === 'DELETE') return new Response(null, { status: 204 });
    if (url === '/api/chat') return Response.json({ messages: [], options: [], question: null, preview: null, order: null, cart });
    throw new Error('Unexpected request');
  }));
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); delete (navigator as unknown as { mediaDevices?: unknown }).mediaDevices; });

it('completes search, add, bill and spoken approval through the real Chat, with the displayed bill code', async () => {
  await mount(); await start();
  await ask('find dosa'); expect(sent()).toEqual([{ text: 'find dosa', via: 'voice' }]);
  await reply('Here is a dosa.', { type: 'options', options: [{ dish, restaurant, eta_minutes: 25, reason: 'A good pick.' }] }); await read('Here is a dosa.');
  await ask('add dosa'); await reply('Added dosa.', { type: 'cart', cart }); await read('Added dosa.');
  await ask('check my order'); await reply('Your total is ₹343.', preview()); await read('Your total is ₹343.');
  expect(screen.getByRole('region', { name: 'Check your order' })).toBeTruthy();
  await ask('haan', 'yes'); expect(sent().at(-1)).toEqual({ text: 'yes', via: 'voice', bill: 'bill-A' });
  await reply('Your order is placed.', { type: 'order', order });
  expect(screen.getByText('Genie is speaking. Talk to interrupt.')).toBeTruthy();
  await read('Your order is placed.'); expect(audio.play).toHaveBeenCalledTimes(4);
  expect(screen.getByLabelText('Message Genie')).toBeTruthy(); expect(screen.getByText(/Order O1/)).toBeTruthy();
  expect(audio.stop).toHaveBeenCalled(); expect(Socket.latest.close).toHaveBeenCalled();
});
it('does not send approval when the independent transcript and tool text differ', async () => {
  await mount(); await start(); await ask('check order'); await reply('Total ₹343.', preview()); await read('Total ₹343.');
  await ask('maybe later', 'yes'); await content({ turnComplete: true });
  expect(sent()).toHaveLength(1); expect(screen.getByText("I'm not sure I heard you. Tap the button to order, or say it again.")).toBeTruthy();
  expect(screen.getByText('Listening… just talk')).toBeTruthy();
});
it('does not send a yes that began before the new bill arrived', async () => {
  await mount(); await start(); await ask('check order');
  mic.onAudio('AAA=', 0); mic.onAudio('AAA=', 0); mic.onAudio('AAA=', 0); mic.onAudio('AAA=', .3);
  await content({ inputTranscription: { text: 'yes' } });
  Socket.latest.receive({ toolCall: { functionCalls: [{ id: 'early-yes', name: 'ask_genie', args: { text: 'yes' } }] } }); await flush();
  await reply('Total ₹343.', preview('new-bill')); await flush();
  expect(sent()).toHaveLength(1); expect(screen.getByText("I'm not sure I heard you. Tap the button to order, or say it again.")).toBeTruthy();
});
it('updates Heard as words arrive, connects visibly, mutes, unmutes, and interrupts playback', async () => {
  await mount(); await start(false); expect(screen.getByText('Connecting…')).toBeTruthy();
  Socket.latest.receive({ setupComplete: {} }); await flush();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Mute microphone' }));
  fireEvent.click(screen.getByRole('button', { name: 'Mute microphone' })); expect(screen.getByText('Microphone is off')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Unmute microphone' })); expect(audio.mute).toHaveBeenLastCalledWith(false);
  await content({ inputTranscription: { text: 'find ' } }); expect(screen.getByText(/Heard:.*find/)).toBeTruthy();
  await content({ inputTranscription: { text: 'dosa' } }); expect(screen.getByText(/Heard:.*find dosa/)).toBeTruthy();
  Socket.latest.receive({ toolCall: { functionCalls: [{ id: 'c', name: 'ask_genie', args: { text: 'find dosa' } }] } }); await flush();
  expect(screen.getByText('Thinking…')).toBeTruthy(); await reply('Here is dosa.'); await content({ modelTurn: { parts: [{ inlineData: { data: 'AAA=' } }] } });
  audio.clear.mockClear(); await content({ interrupted: true }); expect(audio.clear).toHaveBeenCalledOnce(); expect(screen.getByText('Listening… just talk')).toBeTruthy();
  await content({ modelTurn: { parts: [{ inlineData: { data: 'AAA=' } }] } }); expect(audio.play).toHaveBeenCalledOnce();
});
it.each(['503', 'socket before setup', 'socket after setup'])('uses the existing step-by-step loop after %s', async failure => {
  if (failure === '503') liveStatus = 503;
  await mount(); await start(failure !== 'socket before setup');
  if (failure !== '503') { Socket.latest.onerror?.(); await flush(); }
  expect(recorder.record).toHaveBeenCalledOnce(); expect(screen.getByText('Listening…')).toBeTruthy(); expect(audio.stop).toHaveBeenCalled();
  expect(screen.getByRole('button', { name: 'Finish sentence' })).toBeTruthy();
});
it('stops and releases live resources on panel close, ignores late events, and restores composer focus after End', async () => {
  await mount(); await start(); const late = Socket.latest.onmessage;
  fireEvent.click(screen.getByRole('button', { name: 'Close elsewhere' })); expect(audio.stop).toHaveBeenCalled(); expect(Socket.latest.close).toHaveBeenCalled();
  await act(async () => late?.({ data: JSON.stringify({ serverContent: { inputTranscription: { text: 'late words' } } }) }));
  fireEvent.click(screen.getByRole('button', { name: 'Open' })); expect(screen.queryByText(/late words/)).toBeNull(); expect(sent()).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: 'Start microphone' })); await flush(); Socket.latest.onopen?.(); Socket.latest.receive({ setupComplete: {} }); await flush();
  fireEvent.click(screen.getByRole('button', { name: 'End' })); expect(document.activeElement).toBe(screen.getByLabelText('Message Genie'));
});
it('keeps an approval running when the panel closes and leaves its finished order visible without speech', async () => {
  await mount(); await start(); await ask('bill'); await reply('Total ₹343.', preview()); await read('Total ₹343.');
  await ask('yes'); fireEvent.click(screen.getByRole('button', { name: 'Close elsewhere' })); expect(signal?.aborted).toBe(false);
  await reply('Order placed.', { type: 'order', order }); expect(signal?.aborted).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Open' })); expect(screen.getByText(/Order O1/)).toBeTruthy(); expect(audio.play).toHaveBeenCalledOnce();
});
it('shows the new privacy note again for old consent and remembers only v2 acceptance', async () => {
  localStorage.setItem('twiggy:voice-consent', 'accepted'); await mount(); fireEvent.click(screen.getByRole('button', { name: 'Start microphone' }));
  expect(within(screen.getByRole('region', { name: 'Talk to Genie' })).getByText("Talk to Genie in real time. Your voice goes to Google, with Groq as a backup, and may be used to improve their services. Twiggy doesn't save recordings.")).toBeTruthy();
  expect(audio.start).not.toHaveBeenCalled(); fireEvent.click(screen.getByRole('button', { name: 'Start' })); await flush(); expect(localStorage.getItem('twiggy:voice-consent-v2')).toBe('accepted');
});
it.each(['hidden', 'identity event', 'New chat', 'unmount'])('stops live on %s', async route => {
  await mount(); await start(); audio.stop.mockClear();
  if (route === 'hidden') { vi.mocked(Object.getOwnPropertyDescriptor(document, 'visibilityState')!.get!).mockReturnValue('hidden'); fireEvent(document, new Event('visibilitychange')); }
  else if (route === 'identity event') fireEvent(window, new Event('twiggy:identity'));
  else if (route === 'New chat') { fireEvent.click(screen.getByRole('button', { name: 'New chat' })); await flush(); }
  else cleanup();
  expect(audio.stop).toHaveBeenCalled(); expect(Socket.latest.close).toHaveBeenCalled();
});
it('exposes live and stops on identity change or sign-out through the hook', async () => {
  const options = { enabled: true, identity: 'one', send: vi.fn(async () => ({ done: true })), onDraft: vi.fn(), onSignIn: vi.fn() };
  const { result, rerender } = renderHook(props => useVoice(props), { initialProps: options });
  act(() => result.current.accept()); await flush(); Socket.latest.onopen?.(); Socket.latest.receive({ setupComplete: {} }); await flush(); expect(result.current.live).toBe(true);
  rerender({ ...options, identity: 'two' }); expect(result.current.active).toBe(false); expect(result.current.live).toBe(false);
  act(() => result.current.accept()); await flush(); rerender({ ...options, enabled: false }); expect(result.current.active).toBe(false); expect(audio.stop).toHaveBeenCalled();
});
