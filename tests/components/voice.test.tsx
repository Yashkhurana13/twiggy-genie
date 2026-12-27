// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import Chat from '@/components/chat';
import { StoreProvider, useStore } from '@/components/store';
import type { GenieEvent } from '@/genie/events';
import type { Recording } from '@/lib/voice-recorder';
import { cart, dish, order, profile, restaurant } from './fixtures';
import { installDialogSupport } from './dialog-support';
const recorder = vi.hoisted(() => ({ record: vi.fn(), finish: vi.fn(), stop: vi.fn() }));
vi.mock('@/lib/voice-recorder', async original => ({ ...await original<typeof import('@/lib/voice-recorder')>(), createVoiceRecorder: () => recorder }));
vi.mock('next/navigation', () => ({ usePathname: () => '/', useRouter: () => ({ replace: vi.fn() }) }));
class Recognition {
  static latest: Recognition;
  lang = ''; interimResults = false; continuous = false;
  onresult: ((e: { results: { transcript: string }[][] }) => void) | null = null;
  onend: (() => void) | null = null; onerror: ((e: { error: string }) => void) | null = null;
  start = vi.fn(); abort = vi.fn(); constructor() { Recognition.latest = this; }
}
class Utterance { lang = ''; voice: unknown; onend: (() => void) | null = null; onerror: (() => void) | null = null; constructor(public text: string) {} }
const resume = vi.fn(async () => {});
let emit: (event: GenieEvent) => void, record: (value: Recording) => void;
let transcribeStatus: number;
let transcript: string;
let confident: boolean;
let transcription: Promise<Response> | undefined;
let transcriptionSignal: AbortSignal | null | undefined;
let chatSignal: AbortSignal | null | undefined;
const synthesis = { getVoices: () => [], speak: vi.fn(), cancel: vi.fn() };
function Controls() { const { openGenie, closeGenie } = useStore(); return <><button onClick={() => openGenie()}>Open</button><button onClick={closeGenie}>Close elsewhere</button></>; }
async function mount() { render(<StoreProvider><Controls /><Chat /></StoreProvider>); fireEvent.click(screen.getByRole('button', { name: 'Open' })); await screen.findByLabelText('Message Genie'); }
async function start() { fireEvent.click(screen.getByRole('button', { name: 'Start microphone' })); fireEvent.click(screen.getByRole('button', { name: 'Start' })); await screen.findByText('Listening…'); }
async function heard() { await act(async () => record({ kind: 'audio', audio: new Blob(['speech'], { type: 'audio/webm;codecs=opus' }) })); }
async function reply(...events: GenieEvent[]) { await act(async () => events.forEach(emit)); }
beforeEach(() => {
  installDialogSupport(); localStorage.clear(); vi.clearAllMocks(); transcribeStatus = 200; chatSignal = undefined; emit = undefined!;
  transcript = 'dosa please'; confident = true; transcription = undefined; transcriptionSignal = undefined;
  recorder.record.mockImplementation(() => new Promise<Recording>(resolve => { record = resolve; }));
  vi.stubGlobal('AudioContext', class { state = 'suspended'; resume = () => { this.state = 'running'; return resume(); }; });
  vi.stubGlobal('MediaRecorder', class { static isTypeSupported() { return true; } });
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: vi.fn() } });
  vi.stubGlobal('SpeechSynthesisUtterance', Utterance); vi.stubGlobal('speechSynthesis', synthesis);
  vi.stubGlobal('matchMedia', () => ({ matches: false })); vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/me') return Response.json(profile);
    if (url === '/api/cart') return Response.json(cart);
    if (url.startsWith('/api/voice/transcribe')) { transcriptionSignal = init?.signal; return transcription ?? Response.json(transcribeStatus === 200 ? { text: transcript, confident } : { error: { code: 'VOICE_UNAVAILABLE' } }, { status: transcribeStatus }); }
    if (url === '/api/voice/speak') return Response.json({ text: 'Here are your picks.', language: 'en-IN' });
    if (url === '/api/chat' && init?.method === 'POST') { chatSignal = init.signal; return new Response(new ReadableStream({ start(c) { emit = event => c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`)); } })); }
    if (url === '/api/chat' && init?.method === 'DELETE') return new Response(null, { status: 204 });
    if (url === '/api/chat') return Response.json({ messages: [], options: [], question: null, preview: null, order: null, cart });
    throw new Error(`Unexpected fetch ${url}`);
  }));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); delete (navigator as unknown as { mediaDevices?: unknown }).mediaDevices; });
it('asks before using the mic, remembers Start, and lets Not now keep typing available', async () => {
  await mount(); fireEvent.click(screen.getByRole('button', { name: 'Start microphone' }));
  expect(screen.getByText("Talk to Genie in real time. Your voice goes to Google, with Groq as a backup, and may be used to improve their services. Twiggy doesn't save recordings.")).toBeTruthy();
  expect(screen.getByText('Genie saves a short text summary of chats, which you can delete in Account; no recordings are saved.')).toBeTruthy();
  expect(recorder.record).not.toHaveBeenCalled(); fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
  expect(screen.getByLabelText('Message Genie')).toBeTruthy(); await start(); expect(resume).toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'End' })); fireEvent.click(screen.getByRole('button', { name: 'Start microphone' }));
  expect(screen.queryByRole('button', { name: 'Start' })).toBeNull(); expect(screen.getByText('Listening…')).toBeTruthy();
});
it('survives blocked localStorage', async () => {
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); }); vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
  await mount(); await start(); fireEvent.click(screen.getByRole('button', { name: 'End' })); expect(screen.getByLabelText('Message Genie')).toBeTruthy();
});
it('replaces the composer, sends raw audio then a voice turn, and speaks once after done', async () => {
  await mount(); await start(); expect(screen.queryByLabelText('Message Genie')).toBeNull();
  expect(screen.getByRole('status', { name: 'Voice status' }).textContent).toBe('Listening…');
  await heard(); expect(screen.getByText('Thinking…')).toBeTruthy(); expect(screen.getByText(/Heard:.*dosa please/)).toBeTruthy();
  expect(fetch).toHaveBeenCalledWith('/api/voice/transcribe?language=en-IN', expect.objectContaining({ method: 'POST', body: expect.any(Blob), headers: { 'Content-Type': 'audio/webm' }, signal: expect.any(AbortSignal) }));
  const request = vi.mocked(fetch).mock.calls.find(([url, init]) => url === '/api/chat' && init?.method === 'POST'); expect(JSON.parse(request![1]!.body as string)).toEqual({ text: 'dosa please', via: 'voice' });
  await reply({ type: 'text', text: 'Here are your picks.' }); expect(synthesis.speak).not.toHaveBeenCalled();
  await reply({ type: 'done' }); await waitFor(() => expect(synthesis.speak).toHaveBeenCalledOnce());
  expect(screen.getByText('Genie is speaking. Tap to talk.')).toBeTruthy(); expect(recorder.record).toHaveBeenCalledOnce();
  await act(async () => synthesis.speak.mock.calls[0][0].onend()); expect(recorder.record).toHaveBeenCalledTimes(2);
});
it('End and hidden tabs cancel recording; a late result cannot send or reopen the mic', async () => {
  await mount(); await start(); const late = record;
  vi.mocked(Object.getOwnPropertyDescriptor(document, 'visibilityState')!.get!).mockReturnValue('hidden'); fireEvent(document, new Event('visibilitychange'));
  await act(async () => late({ kind: 'audio', audio: new Blob(['late']) }));
  expect(screen.getByLabelText('Message Genie')).toBeTruthy(); expect(recorder.stop).toHaveBeenCalled(); expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).startsWith('/api/voice'))).toBe(false);
});
it.each(['first', 'second'] as const)('stops an unsure yes for a waiting %s-stage bill without sending it', async stage => {
  await mount();
  fireEvent.change(screen.getByLabelText('Message Genie'), { target: { value: 'check my order' } }); fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
  await waitFor(() => expect(emit).toBeTypeOf('function'));
  await reply({ type: 'preview', stage, bill: `${stage}-bill`, preview: { ...cart, address: 'MG Road', confirmation_id: 'private', expires_at: new Date(Date.now() + 600000).toISOString(), needs_acknowledgement: stage === 'second', reasons: [] } }, { type: 'done' });
  transcript = 'yes'; confident = false; await start(); await heard();
  expect(screen.getByText("I'm not sure I heard you. Tap the button to order, or say it again.")).toBeTruthy();
  expect(screen.getByLabelText('Message Genie')).toBeTruthy();
  const sent = vi.mocked(fetch).mock.calls.filter(([url, init]) => url === '/api/chat' && init?.method === 'POST');
  expect(sent).toHaveLength(1);
  expect(JSON.parse(sent[0][1]!.body as string)).toEqual({ text: 'check my order', via: 'typed' });
});
it.each([false, true])('uses a bill received during voice when the next yes has confidence %s', async sure => {
  await mount(); await start(); await heard();
  await reply({ type: 'preview', stage: 'first', bill: 'new-voice-bill', preview: { ...cart, address: 'MG Road', confirmation_id: 'private', expires_at: new Date(Date.now() + 600000).toISOString(), needs_acknowledgement: false, reasons: [] } }, { type: 'done' });
  await waitFor(() => expect(synthesis.speak).toHaveBeenCalledOnce());
  await act(async () => synthesis.speak.mock.calls[0][0].onend());
  expect(screen.getByText('Listening…')).toBeTruthy();
  transcript = 'yes'; confident = sure; await heard();
  const sent = vi.mocked(fetch).mock.calls.filter(([url, init]) => url === '/api/chat' && init?.method === 'POST');
  if (sure) {
    expect(sent).toHaveLength(2);
    expect(JSON.parse(sent[1][1]!.body as string)).toEqual({ text: 'yes', via: 'voice', bill: 'new-voice-bill' });
    expect(screen.getByText('Thinking…')).toBeTruthy();
  } else {
    expect(sent).toHaveLength(1);
    expect(JSON.parse(sent[0][1]!.body as string)).toEqual({ text: 'dosa please', via: 'voice' });
    expect(screen.getByText("I'm not sure I heard you. Tap the button to order, or say it again.")).toBeTruthy();
    expect(screen.getByLabelText('Message Genie')).toBeTruthy();
  }
});
it('sends an unsure yes as a normal voice message with no bill waiting', async () => {
  transcript = 'yes'; confident = false; await mount(); await start(); await heard();
  const sent = vi.mocked(fetch).mock.calls.filter(([url, init]) => url === '/api/chat' && init?.method === 'POST');
  expect(sent).toHaveLength(1);
  expect(JSON.parse(sent[0][1]!.body as string)).toEqual({ text: 'yes', via: 'voice' });
  expect(screen.getByText('Thinking…')).toBeTruthy();
});
it('sends an unsure doosra wala normally with a bill waiting and no longer treats the old bill as waiting', async () => {
  await mount();
  fireEvent.change(screen.getByLabelText('Message Genie'), { target: { value: 'check my order' } }); fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
  await waitFor(() => expect(emit).toBeTypeOf('function'));
  await reply({ type: 'preview', stage: 'first', bill: 'choice-bill', preview: { ...cart, address: 'MG Road', confirmation_id: 'private', expires_at: new Date(Date.now() + 600000).toISOString(), needs_acknowledgement: false, reasons: [] } }, { type: 'done' });
  transcript = 'doosra wala'; confident = false; await start(); await heard();
  const sent = vi.mocked(fetch).mock.calls.filter(([url, init]) => url === '/api/chat' && init?.method === 'POST');
  expect(sent).toHaveLength(2);
  expect(JSON.parse(sent[1][1]!.body as string)).toEqual({ text: 'doosra wala', via: 'voice', bill: 'choice-bill' });
  await reply({ type: 'text', text: 'Which dish would you like instead?' }, { type: 'done' });
  await waitFor(() => expect(synthesis.speak).toHaveBeenCalledOnce());
  await act(async () => synthesis.speak.mock.calls[0][0].onend());
  transcript = 'yes'; await heard();
  const after = vi.mocked(fetch).mock.calls.filter(([url, init]) => url === '/api/chat' && init?.method === 'POST');
  expect(after).toHaveLength(3);
  expect(JSON.parse(after[2][1]!.body as string)).toEqual({ text: 'yes', via: 'voice' });
});
it('first Escape ends voice and second Escape closes Genie', async () => {
  await mount(); await start(); fireEvent.keyDown(screen.getByRole('button', { name: 'End' }), { key: 'Escape' }); expect(screen.getByLabelText('Message Genie')).toBeTruthy();
  fireEvent.keyDown(screen.getByLabelText('Message Genie'), { key: 'Escape' }); expect(screen.queryByRole('complementary', { name: 'Genie' })).toBeNull();
});
it('explains a denied microphone and leaves typing available', async () => {
  recorder.record.mockRejectedValue(new DOMException('denied', 'NotAllowedError')); await mount(); fireEvent.click(screen.getByRole('button', { name: 'Start microphone' })); fireEvent.click(screen.getByRole('button', { name: 'Start' }));
  await screen.findByText(/Allow microphone access/); expect(screen.getByLabelText('Message Genie')).toBeTruthy();
});
it('falls back to dictation on transcribe 503 and leaves the transcript for review', async () => {
  vi.stubGlobal('SpeechRecognition', Recognition); transcribeStatus = 503; await mount(); await start(); await heard();
  await waitFor(() => expect(Recognition.latest.start).toHaveBeenCalledOnce()); await act(async () => Recognition.latest.onresult?.({ results: [[{ transcript: 'two dosas' }]] }));
  expect((screen.getByLabelText('Message Genie') as HTMLTextAreaElement).value).toBe('two dosas'); expect(screen.getByText(/Check it before sending/)).toBeTruthy();
  expect(vi.mocked(fetch).mock.calls.some(([url, init]) => url === '/api/chat' && init?.method === 'POST')).toBe(false);
});
it('uses dictation when recording is unavailable and hides the mic when neither method exists', async () => {
  vi.stubGlobal('MediaRecorder', undefined); vi.stubGlobal('SpeechRecognition', Recognition); await mount(); await start();
  await act(async () => Recognition.latest.onresult?.({ results: [[{ transcript: 'idli' }]] })); expect((screen.getByLabelText('Message Genie') as HTMLTextAreaElement).value).toBe('idli');
  cleanup(); vi.stubGlobal('SpeechRecognition', undefined); await mount(); expect(screen.queryByRole('button', { name: 'Start microphone' })).toBeNull();
});
it.each([401, 429, 503])('ends on transcribe %s and displays the right message', async status => {
  transcribeStatus = status; await mount(); await start(); await heard();
  if (status === 401) await screen.findByText(/Your session expired/); else await screen.findByText('Voice is busy right now. You can still type.');
  expect(screen.getByLabelText('Message Genie')).toBeTruthy();
});
it('keeps dish buttons working while listening and continues after their spoken reply', async () => {
  await mount(); fireEvent.change(screen.getByLabelText('Message Genie'), { target: { value: 'dosa' } }); fireEvent.click(screen.getByRole('button', { name: 'Send message' })); await waitFor(() => expect(emit).toBeTypeOf('function'));
  await reply({ type: 'options', options: [{ dish, restaurant, eta_minutes: 20, reason: 'A good pick' }] }, { type: 'done' });
  await start(); fireEvent.click(screen.getByRole('button', { name: /Choose/ })); await waitFor(() => expect(screen.getByText('Thinking…')).toBeTruthy());
  expect(recorder.stop).toHaveBeenCalled(); await reply({ type: 'text', text: 'Added it.' }, { type: 'done' }); await waitFor(() => expect(synthesis.speak).toHaveBeenCalledOnce()); await act(async () => synthesis.speak.mock.calls[0][0].onend()); expect(screen.getByText('Listening…')).toBeTruthy();
});
it('New chat aborts the active voice turn and late done cannot play', async () => {
  await mount(); await start(); await heard(); fireEvent.click(screen.getByRole('button', { name: 'New chat' })); expect(chatSignal?.aborted).toBe(true);
  await reply({ type: 'text', text: 'Late reply' }, { type: 'done' }); expect(synthesis.speak).not.toHaveBeenCalled(); expect(screen.getByLabelText('Message Genie')).toBeTruthy();
});
it.each(['order', 'second'] as const)('speaks then ends for %s', async terminal => {
  vi.stubGlobal('EventSource', class extends EventTarget { close() {} }); await mount(); await start(); await heard();
  if (terminal === 'order') await reply({ type: 'order', order });
  else await reply({ type: 'preview', stage: 'second', bill: 'second', preview: { ...cart, total: 2340, address: 'MG Road', confirmation_id: 'private', expires_at: new Date(Date.now() + 600000).toISOString(), needs_acknowledgement: true, reasons: ['ABOVE_2000'] } });
  await reply({ type: 'done' }); await waitFor(() => expect(synthesis.speak).toHaveBeenCalledOnce()); await act(async () => synthesis.speak.mock.calls[0][0].onend());
  expect(screen.getByLabelText('Message Genie')).toBeTruthy(); expect(recorder.record).toHaveBeenCalledOnce();
  if (terminal === 'second') { expect(screen.getByText('Tap the button to confirm this order.')).toBeTruthy(); expect(within(screen.getByRole('region', { name: 'Check your order' })).getByRole('button', { name: 'Yes, order for ₹2,340' })).toBeTruthy(); }
});
it('puts keyboard focus in the voice bar and returns it to the composer after End', async () => {
  await mount(); await start(); expect(screen.getByRole('group', { name: 'Voice conversation' }).contains(document.activeElement)).toBe(true);
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' }); expect(document.activeElement).toBe(screen.getByLabelText('Message Genie'));
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' }); expect(screen.queryByRole('complementary', { name: 'Genie' })).toBeNull();
});
it('remembers acceptance in this panel even when storage is blocked', async () => {
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); }); vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
  await mount(); await start(); fireEvent.click(screen.getByRole('button', { name: 'End' })); fireEvent.click(screen.getByRole('button', { name: 'Start microphone' }));
  expect(screen.queryByRole('button', { name: 'Start' })).toBeNull(); expect(screen.getByText('Listening…')).toBeTruthy();
});
it('ends on an error event without speaking an older saved reply', async () => {
  await mount(); await start(); await heard(); await reply({ type: 'error', message: 'Please try that again.' }, { type: 'done' });
  expect(screen.getByRole('alert').textContent).toContain('Please try that again.'); expect(screen.getByLabelText('Message Genie')).toBeTruthy(); expect(synthesis.speak).not.toHaveBeenCalled();
});
it('typing stops browser read-aloud immediately and ignores a late completion', async () => {
  await mount(); fireEvent.click(screen.getByText('Voice settings')); fireEvent.click(screen.getByLabelText('Read replies aloud'));
  fireEvent.change(screen.getByLabelText('Message Genie'), { target: { value: 'dosa' } }); fireEvent.click(screen.getByRole('button', { name: 'Send message' })); await waitFor(() => expect(emit).toBeTypeOf('function'));
  await reply({ type: 'text', text: 'Picks' }, { type: 'done' }); await waitFor(() => expect(synthesis.speak).toHaveBeenCalledOnce()); const late = synthesis.speak.mock.calls[0][0].onend;
  fireEvent.change(screen.getByLabelText('Message Genie'), { target: { value: 'unsent' } }); expect(synthesis.cancel).toHaveBeenCalledOnce();
  await act(async () => late?.()); expect(screen.queryByText(/Genie is speaking/)).toBeNull(); expect((screen.getByLabelText('Message Genie') as HTMLTextAreaElement).value).toBe('unsent');
});
it.each(['sign-out', 'unmount'])('aborts a pending voice turn on %s and ignores late done', async action => {
  await mount(); await start(); await heard();
  if (action === 'sign-out') fireEvent(window, new Event('twiggy:identity')); else cleanup();
  expect(chatSignal?.aborted).toBe(true); await reply({ type: 'text', text: 'old reply' }, { type: 'done' }); expect(synthesis.speak).not.toHaveBeenCalled(); expect(recorder.record).toHaveBeenCalledOnce();
});
it.each(['End', 'Close elsewhere', 'hidden'])('keeps a spoken yes running after %s, shows the order and stays silent', async action => {
  vi.stubGlobal('EventSource', class extends EventTarget { close() {} });
  await mount();
  fireEvent.change(screen.getByLabelText('Message Genie'), { target: { value: 'check my order' } }); fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
  await waitFor(() => expect(emit).toBeTypeOf('function'));
  await reply({ type: 'preview', stage: 'first', bill: 'first-bill', preview: { ...cart, address: 'MG Road', confirmation_id: 'private', expires_at: new Date(Date.now() + 600000).toISOString(), needs_acknowledgement: false, reasons: [] } }, { type: 'done' });
  transcript = 'yes'; await start(); await heard();
  const sent = vi.mocked(fetch).mock.calls.filter(([url, init]) => url === '/api/chat' && init?.method === 'POST');
  expect(JSON.parse(sent[1][1]!.body as string)).toEqual({ text: 'yes', via: 'voice', bill: 'first-bill' });
  if (action === 'hidden') { vi.mocked(Object.getOwnPropertyDescriptor(document, 'visibilityState')!.get!).mockReturnValue('hidden'); fireEvent(document, new Event('visibilitychange')); }
  else fireEvent.click(screen.getByRole('button', { name: action }));
  expect(chatSignal?.aborted).toBe(false);
  if (action === 'Close elsewhere') fireEvent.click(screen.getByRole('button', { name: 'Open' }));
  expect((screen.getByLabelText('Message Genie') as HTMLTextAreaElement).disabled).toBe(true);
  expect((screen.getByRole('button', { name: 'Start microphone' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Start microphone' })); expect(recorder.record).toHaveBeenCalledOnce();
  await reply({ type: 'order', order }, { type: 'text', text: 'Your order is placed.' }, { type: 'done' });
  expect(screen.getByText('Your order is placed.')).toBeTruthy(); expect(screen.getByText(/Order O1/)).toBeTruthy();
  expect((screen.getByLabelText('Message Genie') as HTMLTextAreaElement).disabled).toBe(false);
  expect(synthesis.speak).not.toHaveBeenCalled(); expect(recorder.record).toHaveBeenCalledOnce();
  expect(vi.mocked(fetch).mock.calls.some(([url]) => url === '/api/voice/speak')).toBe(false);
});
it.each(['dish', 'confirm', 'reject'])('replaces transcription with a tapped %s and never sends a late transcript', async action => {
  await mount(); fireEvent.change(screen.getByLabelText('Message Genie'), { target: { value: 'dosa' } }); fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
  await waitFor(() => expect(emit).toBeTypeOf('function'));
  if (action === 'dish') await reply({ type: 'options', options: [{ dish, restaurant, eta_minutes: 20, reason: 'A good pick' }] }, { type: 'done' });
  else await reply({ type: 'preview', stage: 'first', bill: 'tap-bill', preview: { ...cart, address: 'MG Road', confirmation_id: 'private', expires_at: new Date(Date.now() + 600000).toISOString(), needs_acknowledgement: false, reasons: [] } }, { type: 'done' });
  let finish!: (response: Response) => void; transcription = new Promise(resolve => { finish = resolve; });
  await start(); await heard();
  const button = screen.getByRole('button', { name: action === 'dish' ? /Choose/ : action === 'confirm' ? /Place order/ : 'Cancel preview' });
  expect((button as HTMLButtonElement).disabled).toBe(false); fireEvent.click(button);
  const sent = vi.mocked(fetch).mock.calls.filter(([url, init]) => url === '/api/chat' && init?.method === 'POST');
  expect(sent).toHaveLength(2); expect(transcriptionSignal?.aborted).toBe(true);
  expect(JSON.parse(sent[1][1]!.body as string)).toEqual(action === 'dish' ? { choose_dish_id: dish.id, via: 'typed' } : { action, bill: 'tap-bill', via: 'typed' });
  expect((button as HTMLButtonElement).disabled).toBe(true);
  await act(async () => finish(Response.json({ text: 'late yes' })));
  expect(vi.mocked(fetch).mock.calls.filter(([url, init]) => url === '/api/chat' && init?.method === 'POST')).toHaveLength(2);
  expect(screen.queryByText(/late yes/)).toBeNull();
  await reply({ type: 'text', text: 'Tapped turn finished.' }, { type: 'done' });
  await waitFor(() => expect(synthesis.speak).toHaveBeenCalledOnce());
  await act(async () => synthesis.speak.mock.calls[0][0].onend()); expect(screen.getByText('Listening…')).toBeTruthy();
});
