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
async function call(text: string, id: string) {
  Socket.latest.receive({ toolCall: { functionCalls: [{ id, name: 'ask_genie', args: { text } }] } });
  await content({ turnComplete: true });
}
async function ask(text: string, args = text, id = text) {
  mic.onAudio('AAA=', .3); mic.onAudio('AAA=', .3);
  await content({ inputTranscription: { text } });
  await call(args, id);
  if (['yes', 'haan', 'हाँ'].includes(text) || args === 'yes') await flush(600);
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
    if (url === '/api/chat/end') return new Response(null, { status: 202 });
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
  await ask('add dosa'); await call('add dosa', 'add-before');
  await reply('Added dosa.', { type: 'cart', cart }); await flush(300); await call('add dosa', 'add-after');
  expect(sent().filter(input => input.text === 'add dosa')).toHaveLength(1);
  expect(Socket.latest.sent.at(-1)).toEqual({ toolResponse: { functionResponses: [{ id: 'add-after', name: 'ask_genie', response: { reply: 'Added dosa.' } }] } });
  await read('Added dosa.');
  await ask('check my order'); await reply('Your total is ₹343.', preview()); await read('Your total is ₹343.');
  expect(screen.getByRole('region', { name: 'Check your order' })).toBeTruthy();
  await ask('haan', 'yes'); expect(sent().at(-1)).toEqual({ text: 'yes', via: 'voice', bill: 'bill-A' });
  await call('yes', 'yes-before');
  await reply('Your order is placed.', { type: 'order', order });
  await flush(300); await call('yes', 'yes-after');
  expect(sent().filter(input => input.text === 'yes')).toHaveLength(1);
  expect(Socket.latest.sent.at(-1)).toEqual({ toolResponse: { functionResponses: [{ id: 'yes-after', name: 'ask_genie', response: { reply: 'Your order is placed.' } }] } });
  expect(Socket.latest.close).not.toHaveBeenCalled();
  expect(screen.getByText('Genie is speaking. Talk to interrupt.')).toBeTruthy();
  await read('Your order is placed.'); expect(audio.play).toHaveBeenCalledTimes(4);
  expect(screen.getByLabelText('Message Genie')).toBeTruthy(); expect(screen.getByText(/Order O1/)).toBeTruthy();
  expect(audio.stop).toHaveBeenCalled(); expect(Socket.latest.close).toHaveBeenCalled();
});
it('sends the full non-approving transcript when the tool incorrectly says yes', async () => {
  await mount(); await start(); await ask('check order'); await reply('Total ₹343.', preview()); await read('Total ₹343.');
  await ask('maybe later', 'yes');
  expect(sent()).toEqual([{ text: 'check order', via: 'voice' }, { text: 'maybe later', via: 'voice', bill: 'bill-A' }]);
  expect(screen.getByText('Thinking…')).toBeTruthy();
});
it('does not send a yes that began before the new bill arrived', async () => {
  await mount(); await start(); await ask('check order');
  mic.onAudio('AAA=', 0); mic.onAudio('AAA=', 0); mic.onAudio('AAA=', 0); mic.onAudio('AAA=', .3);
  await content({ inputTranscription: { text: 'yes' } });
  await call('yes', 'early-yes');
  await reply('Total ₹343.', preview('new-bill')); await flush(600);
  expect(sent()).toHaveLength(1); expect(screen.getByText("I'm not sure I heard you. Tap the button to order, or say it again.")).toBeTruthy();
});
it('updates Heard as words arrive, connects visibly, mutes, unmutes, and interrupts playback', async () => {
  await mount(); await start(false); expect(screen.getByText('Connecting…')).toBeTruthy();
  Socket.latest.receive({ setupComplete: {} }); await flush();
  expect(screen.getByText('Genie is speaking. Talk to interrupt.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Talk to Genie' }));
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Mute microphone' }));
  fireEvent.click(screen.getByRole('button', { name: 'Mute microphone' })); expect(screen.getByText('Microphone is off')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Unmute microphone' })); expect(audio.mute).toHaveBeenLastCalledWith(false);
  await content({ inputTranscription: { text: 'find ' } }); expect(screen.getByText(/Heard:.*find/)).toBeTruthy();
  await content({ inputTranscription: { text: 'dosa' } }); expect(screen.getByText(/Heard:.*find dosa/)).toBeTruthy();
  await call('find dosa', 'c');
  expect(screen.getByText('Thinking…')).toBeTruthy(); await reply('Here is dosa.'); await content({ modelTurn: { parts: [{ inlineData: { data: 'AAA=' } }] } });
  await content({ outputTranscription: { text: 'Here is dosa.' } });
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
it.each(['nine-minute cap', 'sixty-second turn'])('releases voice at the %s while the sent result still reaches Chat', async limit => {
  await mount(); await start();
  if (limit === 'nine-minute cap') {
    for (let i = 0; i < 12; i++) { await flush(44_000); await content({ inputTranscription: { text: ' ' } }); }
    await flush(11_000);
  }
  await ask('find dosa'); audio.stop.mockClear(); audio.clear.mockClear();
  await flush(limit === 'nine-minute cap' ? 1000 : 60_000);
  expect(audio.stop).toHaveBeenCalledOnce(); expect(audio.clear).toHaveBeenCalled(); expect(Socket.latest.close).toHaveBeenCalledOnce();
  expect(screen.queryByRole('button', { name: 'End' })).toBeNull(); expect(signal?.aborted).toBe(false);
  if (limit === 'sixty-second turn') expect(screen.getByText('You can still type your message.')).toBeTruthy();
  await reply('Here is a dosa.', { type: 'options', options: [{ dish, restaurant, eta_minutes: 25, reason: 'A good pick.' }] });
  expect(screen.getByText('Here is a dosa.')).toBeTruthy(); expect(screen.getByRole('button', { name: /Choose Mysore Masala Dosa/ })).toBeTruthy();
  expect(signal?.aborted).toBe(false); expect(audio.play).not.toHaveBeenCalled();
  expect(vi.mocked(fetch).mock.calls.filter(([url]) => url === '/api/voice/reply')).toHaveLength(0);
});
it('sends waiting sentences once in spoken order through Chat and speaks the reply to the last call', async () => {
  await mount(); await start(); await ask('find dosa'); await ask('add a dosa.', 'add a dosa.', 'add'); await ask('make it spicy', 'make it spicy', 'spicy');
  expect(sent()).toEqual([{ text: 'find dosa', via: 'voice' }]);
  expect(Socket.latest.sent.at(-1)).toEqual({ toolResponse: { functionResponses: [{ id: 'add', name: 'ask_genie', response: { reply: '' } }] } });
  await reply('Here is a dosa.');
  expect(sent()).toEqual([{ text: 'find dosa', via: 'voice' }, { text: 'add a dosa. make it spicy', via: 'voice' }]);
  await reply('Added spicy dosa.', { type: 'cart', cart });
  expect(Socket.latest.sent.at(-1)).toEqual({ toolResponse: { functionResponses: [{ id: 'spicy', name: 'ask_genie', response: { reply: 'Added spicy dosa.' } }] } });
  await read('Added spicy dosa.'); expect(audio.play).toHaveBeenCalledOnce();
});
it.each(['', 'please '])('shows late transcription after a completed add without sending another Chat turn: %j', async prefix => {
  await mount(); await start();
  mic.onAudio('AAA=', .3); mic.onAudio('AAA=', .3); // Speech can precede its delayed transcription.
  if (prefix) await content({ inputTranscription: { text: prefix } });
  await call('add one more', 'add'); await reply('Added dosa.', { type: 'cart', cart });
  await content({ inputTranscription: { text: 'add one more' }, turnComplete: true }); await call('add one more', 'repeat');
  expect(screen.getByText('Heard: “' + prefix + 'add one more”')).toBeTruthy();
  expect(sent()).toEqual([{ text: 'add one more', via: 'voice' }]);
  expect(Socket.latest.sent.at(-1)).toEqual({ toolResponse: { functionResponses: [{ id: 'repeat', name: 'ask_genie', response: { reply: 'Added dosa.' } }] } });
});
it('shows the new privacy note again for old consent and remembers only v3 acceptance', async () => {
  localStorage.setItem('twiggy:voice-consent-v2', 'accepted'); await mount(); fireEvent.click(screen.getByRole('button', { name: 'Start microphone' }));
  expect(within(screen.getByRole('region', { name: 'Talk to Genie' })).getByText("Talk to Genie in real time. Your voice goes to Google, with Groq as a backup, and may be used to improve their services. Twiggy doesn't save recordings.")).toBeTruthy();
  expect(screen.getByText('Genie saves a short text summary of chats, which you can delete in Account; no recordings are saved.')).toBeTruthy();
  expect(audio.start).not.toHaveBeenCalled(); fireEvent.click(screen.getByRole('button', { name: 'Start' })); await flush(); expect(localStorage.getItem('twiggy:voice-consent-v3')).toBe('accepted');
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

it('sends a true second add when the user says the same words again', async () => {
  await mount(); await start(); await ask('ek aur add kar do'); await reply('Added dosa.', { type: 'cart', cart }); await read('Added dosa.');
  await ask('ek aur add kar do', 'ek aur add kar do', 'second-add');
  expect(sent()).toEqual([{ text: 'ek aur add kar do', via: 'voice' }, { text: 'ek aur add kar do', via: 'voice' }]);
  await reply('Added another dosa.', { type: 'cart', cart }); await read('Added another dosa.');
  expect(audio.play).toHaveBeenCalledTimes(2); expect(screen.getByText('Listening… just talk')).toBeTruthy();
});
it('ignores early completions through a slow Genie turn and preserves the later audio', async () => {
  await mount(); await start(); await ask('find dosa'); await flush(9000);
  expect(screen.getByText('Thinking…')).toBeTruthy();
  await reply('Here is a dosa.'); await content({ turnComplete: true });
  expect(audio.drained).not.toHaveBeenCalled(); await read('Here is a dosa.');
  expect(audio.play).toHaveBeenCalledOnce(); expect(screen.getByText('Listening… just talk')).toBeTruthy();
});
it('shows the on-screen fallback at eight seconds with no output and accepts the next utterance', async () => {
  await mount(); await start(); await ask('find dosa'); await reply('Here is a dosa.');
  await flush(7999); expect(screen.queryByText('Please read the reply on screen.')).toBeNull();
  await flush(1); expect(screen.getByText('Please read the reply on screen.')).toBeTruthy(); expect(screen.getByText('Listening… just talk')).toBeTruthy();
  expect(audio.play).not.toHaveBeenCalled(); await ask('add dosa'); await reply('Added dosa.', { type: 'cart', cart }); await read('Added dosa.');
  expect(sent()).toHaveLength(2); expect(audio.play).toHaveBeenCalledOnce();
});
it('blocks the user’s approval words when the model should be reading Genie’s reply', async () => {
  await mount(); await start(); await ask('check order'); await reply('Total ₹343.', preview()); await read('Total ₹343.');
  await ask('yes'); await reply('Your order is placed.', { type: 'order', order });
  audio.play.mockClear(); await read('Yes, confirm the order.');
  expect(audio.play).not.toHaveBeenCalled(); expect(screen.getByText('Please read the reply on screen.')).toBeTruthy(); expect(screen.getByText(/Order O1/)).toBeTruthy();
});
it('recovers a short reading once before showing the on-screen fallback', async () => {
  await mount(); await start(); await ask('find dosa'); await reply('Your dosa is ready and waiting at the restaurant now.');
  await read('Your dosa is ready and'); expect(audio.play).toHaveBeenCalledOnce();
  expect(Socket.latest.sent.at(-1)).toEqual({ realtimeInput: { text: '[GENIE REPLY] Your dosa is ready and waiting at the restaurant now.' } });
  expect(screen.queryByText('Please read the reply on screen.')).toBeNull();
  await read('Your dosa is ready and');
  expect(screen.getByText('Please read the reply on screen.')).toBeTruthy(); expect(screen.getByText('Listening… just talk')).toBeTruthy();
});

it.each(['End', 'socket then End', 'idle', 'turn timeout', 'cap', 'hidden', 'close'])('hands off memory once after voice %s, after any running turn finishes', async reason => {
  const ended = () => vi.mocked(fetch).mock.calls.filter(([url]) => url === '/api/chat/end');
  await mount(); await start();
  expect(ended()).toHaveLength(0);
  if (reason === 'cap') {
    await content({ interrupted: true });
    for (let i = 0; i < 12; i++) { await flush(44_000); await content({ inputTranscription: { text: ' ' } }); }
    await flush(11_000);
  }
  await ask('find dosa');
  if (reason === 'End') fireEvent.click(screen.getByRole('button', { name: 'End' }));
  else if (reason === 'close') fireEvent.click(screen.getByRole('button', { name: 'Close elsewhere' }));
  else if (reason === 'hidden') { vi.mocked(Object.getOwnPropertyDescriptor(document, 'visibilityState')!.get!).mockReturnValue('hidden'); fireEvent(document, new Event('visibilitychange')); }
  else if (reason === 'socket then End') { Socket.latest.onerror?.(); await flush(); }
  else if (reason === 'turn timeout' || reason === 'cap') await flush(reason === 'cap' ? 1000 : 60_000);
  if (reason !== 'idle') { expect(ended()).toHaveLength(0); expect(signal?.aborted).toBe(false); }
  await reply('Here is a dosa.');
  if (reason === 'idle') { await read('Here is a dosa.'); await flush(45_000); }
  if (reason === 'socket then End') { await flush(); fireEvent.click(screen.getByRole('button', { name: 'End' })); }
  await flush(); expect(ended()).toHaveLength(1);
  fireEvent(window, new Event('pagehide')); await flush(); expect(ended()).toHaveLength(1);
});
it('does not end a voice session without a completed turn', async () => {
  await mount(); await start(); fireEvent.click(screen.getByRole('button', { name: 'End' })); await flush();
  fireEvent.click(screen.getByRole('button', { name: 'Close elsewhere' })); fireEvent(window, new Event('pagehide')); await flush();
  expect(vi.mocked(fetch).mock.calls.filter(([url]) => url === '/api/chat/end')).toHaveLength(0);
});
