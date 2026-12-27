import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createLiveVoice, type LiveSocket } from '@/lib/voice-live';
import type { VoiceSnapshot, VoiceTurnResult } from '@/lib/voice-loop';
import type { LiveVoiceAudio } from '@/lib/voice-live-audio';

function deferred<T>() {
  let resolve!: (value: T) => void;
  return { promise: new Promise<T>(r => { resolve = r; }), resolve };
}
class Socket implements LiveSocket {
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string | Blob }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  sent: unknown[] = [];
  close = vi.fn();
  send(data: string) { this.sent.push(JSON.parse(data)); }
  receive(data: unknown, blob = false) {
    const text = JSON.stringify(data);
    this.onmessage?.({ data: blob ? new Blob([text]) : text });
  }
}
function setup() {
  const socket = new Socket();
  let callbacks!: Parameters<LiveVoiceAudio['start']>[0];
  const drain = deferred<void>();
  const audio = {
    start: vi.fn<LiveVoiceAudio['start']>(async value => { callbacks = value; }),
    stop: vi.fn(), clear: vi.fn(), mute: vi.fn(), play: vi.fn(),
    drained: vi.fn(() => drain.promise), wait: vi.fn(async () => {}), stopWait: vi.fn(),
  };
  const fetcher = vi.fn<typeof fetch>(async path => path.toString().startsWith('/api/voice/live')
    ? Response.json({ token: 'private + token', model: 'models/live', url: 'wss://live.example', expires_in: 60 })
    : Response.json({ text: 'Dosa costs ₹150.', language: 'en-IN' }));
  const send = vi.fn<(input: import('@/lib/chat-client').Turn, signal: AbortSignal) => Promise<VoiceTurnResult>>(async () => ({ done: true }));
  const bill = vi.fn<() => string | undefined>(() => undefined);
  const onFallback = vi.fn(), onSignIn = vi.fn();
  let snapshot!: VoiceSnapshot;
  let status = { live: false, connecting: false, muted: false };
  const connect = vi.fn(() => socket);
  const live = createLiveVoice({ audio, fetch: fetcher, connect, send, bill, language: () => 'en-IN',
    timers: { setTimeout, clearTimeout }, onFallback, onSignIn,
    onChange: value => { snapshot = value; }, onStatus: value => { status = value; },
  });
  return { live, socket, audio, drain, fetcher, send, bill, connect, onFallback, onSignIn,
    state: () => snapshot, status: () => status,
    mic(level = .2) { callbacks.onAudio('AQI=', level); },
    content(value: object, blob = false) { socket.receive({ serverContent: value }, blob); },
    call(text: unknown, id = 'c1', name = 'ask_genie') { socket.receive({ toolCall: { functionCalls: [{ id, name, args: { text } }] } }); },
  };
}
type Setup = ReturnType<typeof setup>;
async function flush(ms = 0) { await vi.advanceTimersByTimeAsync(ms); }
async function start(s: Setup) {
  s.live.start(); await flush(); s.socket.onopen?.();
  s.socket.receive({ setupComplete: {} }); await flush();
}
async function ask(s: Setup, text = 'dosa please', id = 'c1') {
  s.content({ inputTranscription: { text } }); s.call(text, id); await flush();
}
const sound = { modelTurn: { parts: [{ inlineData: { data: 'AQI=' } }] } };
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it('connects with a temporary token, sends only setup, and keeps the mic gated until setupComplete (including Blob messages)', async () => {
  const s = setup(); s.live.start(); await flush();
  expect(s.fetcher).toHaveBeenCalledWith('/api/voice/live?language=en-IN', expect.objectContaining({ method: 'POST', signal: expect.any(AbortSignal) }));
  expect(s.fetcher.mock.calls[0][1]?.body).toBeUndefined();
  expect(s.connect).toHaveBeenCalledWith('wss://live.example?access_token=private%20%2B%20token');
  expect(s.status().connecting).toBe(true);
  s.socket.onopen?.(); expect(s.socket.sent).toEqual([{ setup: { model: 'models/live' } }]);
  s.mic(); expect(s.socket.sent).toHaveLength(1);
  s.socket.receive({ setupComplete: {} }, true); await flush(); s.mic();
  expect(s.socket.sent[1]).toEqual({ realtimeInput: { audio: { data: 'AQI=', mimeType: 'audio/pcm;rate=16000' } } });
  expect(s.status().connecting).toBe(false); s.live.end();
});
it('drops unsolicited model sound, returns the checked reply to ask_genie, and only then plays PCM', async () => {
  const s = setup(); await start(s); s.content(sound); await flush(); expect(s.audio.play).not.toHaveBeenCalled();
  const turn = deferred<VoiceTurnResult>(); s.send.mockReturnValue(turn.promise);
  await ask(s); s.content(sound); await flush(); expect(s.audio.play).not.toHaveBeenCalled();
  expect(s.send).toHaveBeenCalledExactlyOnceWith({ text: 'dosa please', via: 'voice' }, expect.any(AbortSignal));
  turn.resolve({ done: true }); await flush();
  expect(s.fetcher).toHaveBeenLastCalledWith('/api/voice/reply', expect.objectContaining({ method: 'POST' }));
  expect(s.socket.sent.at(-1)).toEqual({ toolResponse: { functionResponses: [{ id: 'c1', name: 'ask_genie', response: { reply: 'Dosa costs ₹150.' } }] } });
  s.content({ outputTranscription: { text: 'Dosa costs ₹150.' }, ...sound }); await flush();
  expect(s.audio.play).toHaveBeenCalledExactlyOnceWith('AQI=');
  s.content({ turnComplete: true }); await flush(); expect(s.state().state).toBe('speaking');
  s.drain.resolve(); await flush(); expect(s.state().state).toBe('listening');
  s.content(sound); await flush(); expect(s.audio.play).toHaveBeenCalledOnce(); s.live.end();
});
it.each([undefined, null, '', '   ', 123, {}])('answers an invalid text with silence and sends nothing: %j', async text => {
  const s = setup(); await start(s); s.call(text); await flush();
  expect(s.send).not.toHaveBeenCalled();
  expect(s.socket.sent.at(-1)).toEqual({ toolResponse: { functionResponses: [{ id: 'c1', name: 'ask_genie', response: { reply: '' } }] } });
  s.content(sound); await flush(); expect(s.audio.play).not.toHaveBeenCalled(); s.live.end();
});
it('answers unknown functions with silence, without falling back to the transcript', async () => {
  const s = setup(); await start(s); s.content({ inputTranscription: { text: 'yes' } }); s.call('yes', 'bad', 'place_order');
  s.content({ turnComplete: true }); await flush();
  expect(s.send).not.toHaveBeenCalled(); expect(s.socket.sent.at(-1)).toEqual({ toolResponse: { functionResponses: [{ id: 'bad', name: 'place_order', response: { reply: '' } }] } }); s.live.end();
});
it('sends streamed words itself if the model completes without a call, then speaks the checked reply as text', async () => {
  const s = setup(); await start(s); s.content({ inputTranscription: { text: 'dosa ' } }, true); s.content({ inputTranscription: { text: 'please' } }); await flush();
  expect(s.state().heard).toBe('dosa please'); expect(s.send).not.toHaveBeenCalled();
  s.content({ turnComplete: true }); await flush();
  expect(s.send).toHaveBeenCalledExactlyOnceWith({ text: 'dosa please', via: 'voice' }, expect.any(AbortSignal));
  expect(s.socket.sent.at(-1)).toEqual({ realtimeInput: { text: '[GENIE REPLY] Dosa costs ₹150.' } }); s.live.end();
});
it.each([{ choose_dish_id: 'dosa', via: 'typed' as const }, { text: 'add it', via: 'typed' as const }])('speaks the checked response to a tapped or typed turn: %j', async input => {
  const s = setup(); await start(s); s.live.turn(input); await flush();
  expect(s.send).toHaveBeenCalledExactlyOnceWith(input, expect.any(AbortSignal));
  expect(s.socket.sent.at(-1)).toEqual({ realtimeInput: { text: '[GENIE REPLY] Dosa costs ₹150.' } }); s.live.end();
});
it.each(['haan', 'हाँ', 'yes'])('permits an order only with independent agreement and the same bill: %s', async text => {
  const s = setup(); s.bill.mockReturnValue('bill-A'); await start(s); s.mic(); s.content({ inputTranscription: { text } }); s.call('yes'); await flush();
  s.content({ turnComplete: true }); await flush();
  expect(s.send).toHaveBeenCalledExactlyOnceWith({ text: 'yes', via: 'voice' }, expect.any(AbortSignal)); s.live.end();
});
it.each(['maybe', '', 'no'])('does not approve a model yes without a separate yes (%s)', async transcript => {
  const s = setup(); s.bill.mockReturnValue('bill-A'); await start(s); s.mic();
  if (transcript) s.content({ inputTranscription: { text: transcript } });
  s.call('yes'); s.content({ turnComplete: true }); await flush();
  if (transcript === 'no') expect(s.send).toHaveBeenCalledExactlyOnceWith({ text: 'no', via: 'voice' }, expect.any(AbortSignal));
  else { expect(s.send).not.toHaveBeenCalled(); expect(s.state().message).toBe("I'm not sure I heard you. Tap the button to order, or say it again."); }
  expect(s.state().state).not.toBe('idle'); s.live.end();
});
it.each([undefined, 'old-bill'])('rejects a yes which started before a new bill arrived (previous %s)', async before => {
  const s = setup(); s.bill.mockReturnValue(before); await start(s); s.mic(); s.bill.mockReturnValue('new-bill');
  s.content({ inputTranscription: { text: 'yes' } }); s.call('yes'); s.content({ turnComplete: true }); await flush();
  expect(s.send).not.toHaveBeenCalled(); expect(s.state().message).toMatch(/not sure I heard/); s.live.end();
});
it('waits for a late independent transcription before approving a call', async () => {
  const s = setup(); s.bill.mockReturnValue('bill'); await start(s); s.mic(); s.call('yes'); await flush(); expect(s.send).not.toHaveBeenCalled();
  s.content({ inputTranscription: { text: 'haan' } }); s.content({ turnComplete: true }); await flush(); expect(s.send).toHaveBeenCalledOnce(); s.live.end();
});
it('serialises turns and keeps only the latest waiting utterance', async () => {
  const s = setup(); const first = deferred<VoiceTurnResult>(); s.send.mockReturnValueOnce(first.promise); await start(s); await ask(s, 'first', 'c1');
  s.content({ turnComplete: true }); await flush(); await ask(s, 'second', 'c2'); s.content({ turnComplete: true }); await flush(); await ask(s, 'newest', 'c3');
  expect(s.send).toHaveBeenCalledTimes(1); expect(s.send.mock.calls[0][1].aborted).toBe(false);
  first.resolve({ done: true }); await flush(); expect(s.send.mock.calls.map(([input]) => input.text)).toEqual(['first', 'newest']); s.live.end();
});
it('lets cancelled calls finish without a tool response or speech and does not abort the Genie turn', async () => {
  const s = setup(); const turn = deferred<VoiceTurnResult>(); s.send.mockReturnValue(turn.promise); await start(s); await ask(s);
  s.socket.receive({ toolCallCancellation: { ids: ['c1'] } }); await flush(); turn.resolve({ done: true }); await flush();
  expect(s.send.mock.calls[0][1].aborted).toBe(false); expect(s.socket.sent.some(value => 'toolResponse' in (value as object))).toBe(false);
  s.content(sound); await flush(); expect(s.audio.play).not.toHaveBeenCalled(); expect(s.state().state).toBe('listening'); s.live.end();
});
it.each(['interrupted', 'tap'])('clears queued audio immediately on %s, closes the gate and keeps listening', async action => {
  const s = setup(); await start(s); await ask(s); s.content(sound); await flush(); s.audio.clear.mockClear();
  if (action === 'tap') s.live.tap(); else { s.content({ interrupted: true }); await flush(); }
  expect(s.audio.clear).toHaveBeenCalledOnce(); expect(s.state().state).toBe('listening');
  s.content(sound); await flush(); expect(s.audio.play).toHaveBeenCalledOnce(); s.live.end();
});
it('mutes and unmutes the mic while listening without closing the session', async () => {
  const s = setup(); await start(s); s.live.tap(); s.mic(); expect(s.status().muted).toBe(true); expect(s.audio.mute).toHaveBeenLastCalledWith(true);
  expect(s.socket.sent).toHaveLength(1); s.live.tap(); s.mic(); expect(s.status().muted).toBe(false); expect(s.socket.sent).toHaveLength(2); s.live.end();
});
it.each(['It costs ₹151.', 'One two three four five extra invented words.', 'x'.repeat(100)])('blocks an unchecked reading: %s', async text => {
  const s = setup(); await start(s); await ask(s); s.content({ outputTranscription: { text }, ...sound }); await flush();
  expect(s.audio.clear).toHaveBeenCalled(); expect(s.audio.play).not.toHaveBeenCalled(); expect(s.state().message).toBe('Please read the reply on screen.');
  s.content(sound); await flush(); expect(s.audio.play).not.toHaveBeenCalled(); s.live.end();
});
it('accepts Devanagari digits, number commas, case, punctuation, spelling differences and up to four extra Latin words', async () => {
  const s = setup(); s.fetcher.mockImplementation(async path => path.toString().includes('/reply') ? Response.json({ text: 'Dosa costs ₹1,150.', language: 'en-IN' }) : Response.json({ token: 't', model: 'm', url: 'wss://live.example', expires_in: 60 }));
  await start(s); await ask(s); s.content({ outputTranscription: { text: 'DOSA cost ₹११५०.' }, ...sound }); await flush(); expect(s.audio.play).toHaveBeenCalledOnce();
  s.content({ outputTranscription: { text: ' Thank you very much.' }, ...sound }); await flush(); expect(s.audio.play).toHaveBeenCalledTimes(2); s.live.end();
});
it('checks output across pieces and catches a number completed in a later piece', async () => {
  const s = setup(); await start(s); await ask(s); s.content({ outputTranscription: { text: 'Dosa costs ₹1' } }); await flush(); expect(s.state().message).toBe('');
  s.content({ outputTranscription: { text: '51.' }, ...sound }); await flush(); expect(s.audio.play).not.toHaveBeenCalled(); expect(s.state().message).toMatch(/read the reply/); s.live.end();
});
it.each(['dosa please', 'dosa chahiye', 'डोसा चाहिए'])('plays the appropriate waiting cue once after 500 ms and stops it for the reply: %s', async text => {
  const s = setup(); const turn = deferred<VoiceTurnResult>(); s.send.mockReturnValue(turn.promise); await start(s); await ask(s, text);
  await flush(499); expect(s.audio.wait).not.toHaveBeenCalled(); await flush(1);
  expect(s.audio.wait).toHaveBeenCalledExactlyOnceWith(text === 'dosa please' ? 'en-IN' : 'hi-IN'); await flush(2000); expect(s.audio.wait).toHaveBeenCalledOnce();
  turn.resolve({ done: true }); await flush(); expect(s.audio.stopWait).toHaveBeenCalled(); s.live.end();
});
it.each([{ done: true, orderPlaced: true }, { done: true, secondConfirmation: true }])('ends only after the terminal reply has drained: %j', async result => {
  const s = setup(); s.send.mockResolvedValue(result); await start(s); await ask(s); s.content(sound); s.content({ turnComplete: true }); await flush();
  expect(s.state().state).toBe('speaking'); s.drain.resolve(); await flush(); expect(s.state().state).toBe('idle'); expect(s.audio.stop).toHaveBeenCalled();
  if (result.secondConfirmation) expect(s.state().message).toBe('Tap the button to confirm this order.');
});
it('times out listening after 45 seconds, resetting the clock when speech arrives', async () => {
  const s = setup(); await start(s); await flush(44_000); s.content({ inputTranscription: { text: 'hello' } }); await flush(); await flush(44_999); expect(s.state().state).toBe('listening');
  await flush(1); expect(s.state().state).toBe('idle'); expect(s.state().message).toBe('I didn’t hear anything. Tap the mic to try again, or type.');
});
it('defers the nine-minute cap until a running Genie turn finishes, without aborting it', async () => {
  const s = setup(); const turn = deferred<VoiceTurnResult>(); s.send.mockReturnValue(turn.promise); await start(s); await ask(s); await flush(540_000);
  expect(s.state().state).toBe('thinking'); expect(s.send.mock.calls[0][1].aborted).toBe(false); turn.resolve({ done: true }); await flush(); expect(s.state().state).toBe('idle');
});
it.each([429, 503, 500])('silently falls back on setup HTTP %s', async status => {
  const s = setup(); s.fetcher.mockResolvedValue(new Response(null, { status })); s.live.start(); await flush();
  expect(s.onFallback).toHaveBeenCalledOnce(); expect(s.state().message).toBe(''); expect(s.audio.stop).toHaveBeenCalled();
});
it('asks for sign-in on 401 without fallback', async () => {
  const s = setup(); s.fetcher.mockResolvedValue(new Response(null, { status: 401 })); s.live.start(); await flush(); expect(s.onSignIn).toHaveBeenCalledOnce(); expect(s.onFallback).not.toHaveBeenCalled();
});
it.each(['socket error', 'socket close', 'no socket', 'no worklet', 'timeout'])('falls back before setupComplete on %s', async failure => {
  const s = setup();
  if (failure === 'no socket') s.connect.mockImplementation(() => { throw new Error('unsupported'); });
  if (failure === 'no worklet') s.audio.start.mockRejectedValue(new Error('unsupported'));
  s.live.start(); await flush();
  if (failure === 'socket error') s.socket.onerror?.();
  if (failure === 'socket close') s.socket.onclose?.();
  if (failure === 'timeout') await flush(6000);
  await flush(); expect(s.onFallback).toHaveBeenCalledOnce(); expect(s.state().message).toBe('');
});
it('explains microphone refusal without fallback', async () => {
  const s = setup(); s.audio.start.mockRejectedValue(new DOMException('denied', 'NotAllowedError')); s.live.start(); await flush();
  expect(s.onFallback).not.toHaveBeenCalled(); expect(s.state().message).toMatch(/Allow microphone/);
});
it.each(['error', 'goAway'])('releases live resources on %s but waits for the running turn before fallback', async failure => {
  const s = setup(); const turn = deferred<VoiceTurnResult>(); s.send.mockReturnValue(turn.promise); await start(s); await ask(s);
  if (failure === 'error') s.socket.onerror?.(); else s.socket.receive({ goAway: {} }); await flush();
  expect(s.audio.stop).toHaveBeenCalled(); expect(s.onFallback).not.toHaveBeenCalled(); expect(s.send.mock.calls[0][1].aborted).toBe(false);
  turn.resolve({ done: true }); await flush(); expect(s.onFallback).toHaveBeenCalledOnce(); expect(s.audio.play).not.toHaveBeenCalled();
});
it('End releases the mic and socket, never cancels a sent turn, and ignores all late events', async () => {
  const s = setup(); const turn = deferred<VoiceTurnResult>(); s.send.mockReturnValue(turn.promise); await start(s); await ask(s); s.live.end();
  expect(s.audio.stop).toHaveBeenCalled(); expect(s.socket.close).toHaveBeenCalled(); expect(s.send.mock.calls[0][1].aborted).toBe(false);
  turn.resolve({ done: true }); s.content(sound); await flush(6000); expect(s.audio.play).not.toHaveBeenCalled(); expect(s.onFallback).not.toHaveBeenCalled(); expect(s.state().state).toBe('idle');
});
it('never opens the gate for an empty checked reply or a failed Genie turn', async () => {
  const s = setup(); await start(s); s.send.mockResolvedValue({ done: false }); await ask(s); s.content(sound); await flush(); expect(s.audio.play).not.toHaveBeenCalled(); s.live.end();
  const t = setup(); t.fetcher.mockImplementation(async path => path.toString().includes('/reply') ? Response.json({ text: '', language: 'en-IN' }) : Response.json({ token: 't', model: 'm', url: 'wss://live.example', expires_in: 60 }));
  await start(t); await ask(t); t.content(sound); await flush(); expect(t.audio.play).not.toHaveBeenCalled(); t.live.end();
});
it('closes the gate at turnComplete while already queued sound drains', async () => {
  const s = setup(); await start(s); await ask(s); s.content(sound); await flush();
  s.content({ turnComplete: true }); s.content(sound); await flush();
  expect(s.audio.play).toHaveBeenCalledOnce(); expect(s.state().state).toBe('speaking'); s.live.end();
});
it('checks a final number without punctuation at turnComplete and resumes listening on a violation', async () => {
  const s = setup(); await start(s); await ask(s); s.content({ outputTranscription: { text: 'Price ₹151' } }); await flush();
  s.content({ turnComplete: true }); await flush(); expect(s.state().message).toBe('Please read the reply on screen.'); expect(s.state().state).toBe('listening');
  s.content(sound); await flush(); expect(s.audio.play).not.toHaveBeenCalled(); s.live.end();
});
it('does not let microphone noise alone keep an idle conversation open', async () => {
  const s = setup(); await start(s);
  for (let i = 0; i < 45; i++) { s.mic(.1); await flush(1000); }
  expect(s.state().state).toBe('idle'); expect(s.state().message).toMatch(/didn’t hear/);
});
it('keeps only the newest uncancelled queued call and never answers cancelled calls', async () => {
  const s = setup(); const first = deferred<VoiceTurnResult>(); s.send.mockReturnValueOnce(first.promise); await start(s); await ask(s, 'first', 'c1'); s.content({ turnComplete: true }); await flush();
  await ask(s, 'cancelled', 'c2'); s.socket.receive({ toolCallCancellation: { ids: ['c2'] } }); s.content({ turnComplete: true }); await flush();
  await ask(s, 'last', 'c3'); first.resolve({ done: true }); await flush();
  expect(s.send.mock.calls.map(([input]) => input.text)).toEqual(['first', 'last']);
  expect(JSON.stringify(s.socket.sent)).not.toContain('"id":"c2"'); s.live.end();
});
it('suppresses duplicate tool calls, including while Genie is running', async () => {
  const s = setup(); const turn = deferred<VoiceTurnResult>(); s.send.mockReturnValue(turn.promise); await start(s); await ask(s); s.call('dosa please'); await flush();
  turn.resolve({ done: true }); await flush(); s.call('dosa please'); await flush(); expect(s.send).toHaveBeenCalledOnce(); s.live.end();
});
it('ignores stale mic and message callbacks from an ended session after restarting', async () => {
  const s = setup(); await start(s); const late = s.socket.onmessage;
  s.live.end(); await start(s); late?.({ data: JSON.stringify({ serverContent: { inputTranscription: { text: 'private old words' } } }) }); await flush();
  expect(s.state().heard).toBe(''); expect(s.send).not.toHaveBeenCalled(); s.live.end();
});
it('captures the bill for speech starting during a running turn even without a long quiet gap', async () => {
  const s = setup(); const first = deferred<VoiceTurnResult>(); s.send.mockReturnValueOnce(first.promise); await start(s); await ask(s, 'check order', 'bill-call');
  s.mic(); s.bill.mockReturnValue('new-bill');
  s.content({ inputTranscription: { text: 'yes' } }); s.call('yes', 'early-yes'); await flush(); first.resolve({ done: true }); await flush();
  expect(s.send).toHaveBeenCalledOnce(); expect(s.state().message).toBe("I'm not sure I heard you. Tap the button to order, or say it again."); s.live.end();
});
it('rejects a number as soon as it cannot be a prefix of any checked number, even before punctuation arrives', async () => {
  const s = setup(); await start(s); await ask(s); s.content({ outputTranscription: { text: 'Price ₹9' }, ...sound }); await flush();
  expect(s.audio.play).not.toHaveBeenCalled(); expect(s.state().message).toBe('Please read the reply on screen.'); s.live.end();
});
it('uses the independent Hindi utterance for a delayed cue even when the tool translates it to English', async () => {
  const s = setup(); s.send.mockReturnValue(new Promise(() => {})); await start(s); s.content({ inputTranscription: { text: 'haan' } }); s.call('yes'); await flush(500);
  expect(s.audio.wait).toHaveBeenCalledExactlyOnceWith('hi-IN'); s.live.end();
});
it('hands the exact nonempty function argument to the existing chat turn', async () => {
  const s = setup(); await start(s); await ask(s, '  dosa please  ');
  expect(s.send).toHaveBeenCalledExactlyOnceWith({ text: '  dosa please  ', via: 'voice' }, expect.any(AbortSignal)); s.live.end();
});
it('keeps a held approval associated with its independent transcript while mic chunks keep arriving', async () => {
  const s = setup(); s.bill.mockReturnValue('bill'); await start(s); s.mic(); s.call('yes'); await flush(); s.mic();
  s.content({ inputTranscription: { text: 'haan' } }); await flush(); s.mic(); s.content({ turnComplete: true }); await flush();
  expect(s.send).toHaveBeenCalledExactlyOnceWith({ text: 'yes', via: 'voice' }, expect.any(AbortSignal));
  expect(s.socket.sent.at(-1)).toEqual({ toolResponse: { functionResponses: [{ id: 'c1', name: 'ask_genie', response: { reply: 'Dosa costs ₹150.' } }] } }); s.live.end();
});
it('accepts a checked decimal number split immediately after its decimal point', async () => {
  const s = setup(); s.fetcher.mockImplementation(async path => path.toString().includes('/reply') ? Response.json({ text: 'Price ₹1.50.', language: 'en-IN' }) : Response.json({ token: 't', model: 'm', url: 'wss://live.example', expires_in: 60 }));
  await start(s); await ask(s); s.content({ outputTranscription: { text: 'Price ₹1.' }, ...sound }); await flush();
  s.content({ outputTranscription: { text: '50.' }, ...sound }); await flush(); expect(s.audio.play).toHaveBeenCalledTimes(2); expect(s.state().message).toBe(''); s.live.end();
});
