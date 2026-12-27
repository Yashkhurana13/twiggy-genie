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
function setup(language = 'en-IN') {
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
  const live = createLiveVoice({ audio, fetch: fetcher, connect, send, bill, language: () => language,
    timers: { setTimeout, clearTimeout }, onFallback, onSignIn,
    onChange: value => { snapshot = value; }, onStatus: value => { status = value; },
  });
  return { live, socket, audio, drain, fetcher, send, bill, connect, onFallback, onSignIn,
    state: () => snapshot, status: () => status,
    mic(level = .2, data = 'AQI=') { callbacks.onAudio(data, level); },
    content(value: object, blob = false) { socket.receive({ serverContent: value }, blob); },
    call(text: unknown, id = 'c1', name = 'ask_genie', complete = true) {
      socket.receive({ toolCall: { functionCalls: [{ id, name, args: { text } }] } });
      if (complete) socket.receive({ serverContent: { turnComplete: true } });
    },
  };
}
type Setup = ReturnType<typeof setup>;
async function flush(ms = 0) { await vi.advanceTimersByTimeAsync(ms); }
async function start(s: Setup) {
  s.live.start(); await flush(); s.socket.onopen?.();
  s.socket.receive({ setupComplete: {} }); await flush();
  // Existing reply tests start after the interruptible introduction.
  s.content({ interrupted: true }); await flush();
}
async function ask(s: Setup, text = 'dosa please', id = 'c1') {
  if (s.state().state === 'speaking') s.mic();
  s.mic();
  s.content({ inputTranscription: { text } }); s.call(text, id); await flush(s.bill() && ['yes', 'haan', 'हाँ'].includes(text) ? 600 : 0);
}
async function nearCap(s: Setup) {
  for (let i = 0; i < 12; i++) {
    await flush(44_000); s.content({ inputTranscription: { text: ' ' } }); await flush();
  }
  await flush(11_000);
}
const sound = { modelTurn: { parts: [{ inlineData: { data: 'AQI=' } }] } };
async function readingReply(reply: string, result: VoiceTurnResult = { done: true }) {
  const s = setup();
  s.send.mockResolvedValue(result);
  s.fetcher.mockImplementation(async path => Response.json(path.toString().includes('/reply') ? { text: reply } : { token: 't', model: 'm', url: 'wss://live.example' }));
  await start(s); await ask(s);
  return s;
}
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it('plays every frame on arrival in a one-second transcription stream with word and number holds', async () => {
  const s = await readingReply('Masala Dosa (Regular), 272 rupees. Please confirm your order.');
  const pieces = ['Masala Dosa', ' (Regular), two', ' hundred seventy', ' two rupees. Please con', 'firm your order.'];
  const frames: string[] = [];
  for (let i = 0; i < pieces.length; i++) {
    s.content({ outputTranscription: { text: pieces[i] } }); await flush();
    for (let j = 0; j < 4; j++) {
      const data = btoa(`frame-${i}-${j}`); frames.push(data);
      s.content({ modelTurn: { parts: [{ inlineData: { data } }] } }); await flush();
      expect(s.audio.play.mock.calls.map(([frame]) => frame)).toEqual(frames);
      await flush(250);
    }
  }
  s.live.end();
});
it('holds a wrong number prefix then clears scheduled sound on violation and never plays later frames', async () => {
  const s = await readingReply('Total 272 rupees.');
  s.content({ outputTranscription: { text: 'Total ' }, ...sound }); await flush();
  expect(s.audio.play).toHaveBeenCalledOnce(); s.audio.clear.mockClear();
  s.content({ outputTranscription: { text: 'nine' }, ...sound }); await flush();
  expect(s.audio.play).toHaveBeenCalledOnce();
  s.content({ outputTranscription: { text: ' rupees.' }, ...sound }); await flush();
  expect(s.audio.clear).toHaveBeenCalledOnce();
  s.content(sound); s.content({ turnComplete: true }); await flush();
  expect(s.audio.play).toHaveBeenCalledOnce(); expect(s.state().message).toBe('Please read the reply on screen.'); s.live.end();
});
function sentMic(s: Setup) {
  return s.socket.sent.flatMap(value => {
    const input = (value as { realtimeInput?: { audio?: { data: string } } }).realtimeInput;
    return input?.audio ? [input.audio.data] : [];
  });
}
it('replaces echo with equal-length digital silence throughout receipt and playback', async () => {
  const s = await readingReply('Dosa costs ₹150.'); s.socket.sent = [];
  for (const level of [.02, .08, .12, .121, .12]) s.mic(level, 'AQIDBA==');
  expect(sentMic(s)).toEqual(Array(5).fill('AAAAAA=='));
  s.content({ outputTranscription: { text: 'Dosa costs 150.' }, ...sound, turnComplete: true }); await flush();
  s.mic(.05, 'AQI='); expect(sentMic(s).at(-1)).toBe('AAA=');
  s.drain.resolve(); await flush(); s.mic(.05, 'AQI=');
  expect(sentMic(s).at(-1)).toBe('AQI='); s.live.end();
});
it('opens on two consecutive loud frames with three-frame pre-roll, closes after one quiet second, and resets on tap', async () => {
  const s = await readingReply('Dosa costs ₹150.'); s.socket.sent = [];
  const frames = ['AQI=', 'AgM=', 'AwQ=', 'BAU='];
  s.mic(.03, frames[0]); s.mic(.13, frames[1]);
  expect(sentMic(s)).toEqual(['AAA=', 'AAA=']);
  s.mic(.13, frames[2]);
  expect(sentMic(s).slice(-3)).toEqual(frames.slice(0, 3));
  s.mic(.04, frames[3]); expect(sentMic(s).at(-1)).toBe(frames[3]);
  for (let i = 0; i < 9; i++) s.mic(.04, 'BQY=');
  s.mic(.04, 'Bgc='); expect(sentMic(s).at(-1)).toBe('AAA=');
  s.live.tap(); s.mic(.01, 'Bwg='); expect(sentMic(s).at(-1)).toBe('Bwg='); s.live.end();
});
it('never starts a fresh utterance from a quiet hangover frame while reading', async () => {
  const s = await readingReply('Dosa costs ₹150.');
  s.mic(.13); s.mic(.13);
  // A discarded call can finish an utterance without interrupting the reading.
  s.call('', 'invalid'); await flush();
  s.mic(.05);
  s.content({ inputTranscription: { text: 'dosa please' } }); s.call('dosa please', 'repeat'); await flush();
  expect(s.send).toHaveBeenCalledOnce(); s.live.end();
});

it('connects with a temporary token, sends only setup, and keeps the mic gated until setupComplete (including Blob messages)', async () => {
  const s = setup(); s.live.start(); await flush();
  expect(s.fetcher).toHaveBeenCalledWith('/api/voice/live?language=en-IN', expect.objectContaining({ method: 'POST', signal: expect.any(AbortSignal) }));
  expect(s.fetcher.mock.calls[0][1]?.body).toBeUndefined();
  expect(s.connect).toHaveBeenCalledWith('wss://live.example?access_token=private%20%2B%20token');
  expect(s.status().connecting).toBe(true);
  s.socket.onopen?.(); expect(s.socket.sent).toEqual([{ setup: { model: 'models/live' } }]);
  s.mic(); s.mic(); s.mic(); expect(s.socket.sent).toHaveLength(1);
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
  expect(s.audio.play).toHaveBeenCalledOnce();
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
  await flush();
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
  const s = setup(); s.bill.mockReturnValue('bill-A'); await start(s); s.mic(); s.content({ inputTranscription: { text } }); s.call('yes'); await flush(600);
  expect(s.send).toHaveBeenCalledExactlyOnceWith({ text: 'yes', via: 'voice' }, expect.any(AbortSignal)); s.live.end();
});
it.each(['maybe', '', 'no'])('does not approve a model yes without a separate yes (%s)', async transcript => {
  const s = setup(); s.bill.mockReturnValue('bill-A'); await start(s); s.mic();
  if (transcript) s.content({ inputTranscription: { text: transcript } });
  s.call('yes'); await flush(transcript ? 600 : 2000);
  if (transcript) expect(s.send).toHaveBeenCalledExactlyOnceWith({ text: transcript, via: 'voice' }, expect.any(AbortSignal));
  else { expect(s.send).not.toHaveBeenCalled(); expect(s.state().message).toBe("I'm not sure I heard you. Tap the button to order, or say it again."); }
  expect(s.state().state).not.toBe('idle'); s.live.end();
});
it.each([undefined, 'old-bill'])('rejects a yes which started before a new bill arrived (previous %s)', async before => {
  const s = setup(); s.bill.mockReturnValue(before); await start(s); s.mic(); s.bill.mockReturnValue('new-bill');
  s.content({ inputTranscription: { text: 'yes' } }); s.call('yes'); await flush(600);
  expect(s.send).not.toHaveBeenCalled(); expect(s.state().message).toMatch(/not sure I heard/); s.live.end();
});
it('waits for a late independent transcription before approving a call', async () => {
  const s = setup(); s.bill.mockReturnValue('bill'); await start(s); s.mic(); s.call('yes', 'c1', 'ask_genie', false); await flush(); expect(s.send).not.toHaveBeenCalled();
  s.content({ inputTranscription: { text: 'haan' } }); s.content({ turnComplete: true }); await flush(600); expect(s.send).toHaveBeenCalledOnce(); s.live.end();
});
it('serialises turns and joins waiting utterances in spoken order, answering only the last call with the joined reply', async () => {
  const s = setup(); const first = deferred<VoiceTurnResult>(); s.send.mockReturnValueOnce(first.promise); await start(s); await ask(s, 'first', 'c1');
  await ask(s, 'add a dosa.', 'c2'); s.call('add a dosa', 'repeat'); await flush(); await ask(s, 'make it spicy', 'c3');
  expect(s.send).toHaveBeenCalledTimes(1); expect(s.send.mock.calls[0][1].aborted).toBe(false);
  first.resolve({ done: true }); await flush(); expect(s.send.mock.calls.map(([input]) => input.text)).toEqual(['first', 'add a dosa. make it spicy']);
  expect(s.socket.sent.filter(value => 'toolResponse' in (value as object))).toEqual([
    { toolResponse: { functionResponses: [{ id: 'c2', name: 'ask_genie', response: { reply: '' } }] } },
    { toolResponse: { functionResponses: [{ id: 'repeat', name: 'ask_genie', response: { reply: '' } }] } },
    { toolResponse: { functionResponses: [{ id: 'c1', name: 'ask_genie', response: { reply: 'Dosa costs ₹150.' } }] } },
    { toolResponse: { functionResponses: [{ id: 'c3', name: 'ask_genie', response: { reply: 'Dosa costs ₹150.' } }] } },
  ]); s.live.end();
});
it('lets cancelled calls finish without a tool response or speech and does not abort the Genie turn', async () => {
  const s = setup(); const turn = deferred<VoiceTurnResult>(); s.send.mockReturnValue(turn.promise); await start(s); await ask(s);
  s.socket.receive({ toolCallCancellation: { ids: ['c1'] } }); await flush(); turn.resolve({ done: true }); await flush();
  expect(s.send.mock.calls[0][1].aborted).toBe(false); expect(s.socket.sent.some(value => 'toolResponse' in (value as object))).toBe(false);
  s.content(sound); await flush(); expect(s.audio.play).not.toHaveBeenCalled(); expect(s.state().state).toBe('listening'); s.live.end();
});
it.each(['interrupted', 'tap'])('clears queued audio immediately on %s, closes the gate and keeps listening', async action => {
  const s = setup(); await start(s); await ask(s); s.content(sound); s.content({ outputTranscription: { text: 'Dosa costs ₹150.' } }); await flush(); s.audio.clear.mockClear();
  if (action === 'tap') s.live.tap(); else { s.content({ interrupted: true }); await flush(); }
  expect(s.audio.clear).toHaveBeenCalledOnce(); expect(s.state().state).toBe('listening');
  s.content(sound); await flush(); expect(s.audio.play).toHaveBeenCalledOnce(); s.live.end();
});
it('mutes and unmutes the mic while listening without closing the session', async () => {
  const s = setup(); await start(s); s.live.tap(); s.mic(); expect(s.status().muted).toBe(true); expect(s.audio.mute).toHaveBeenLastCalledWith(true);
  expect(s.socket.sent).toHaveLength(2); s.live.tap(); s.mic(); expect(s.status().muted).toBe(false); expect(s.socket.sent).toHaveLength(3); s.live.end();
});
it.each(['It costs ₹151.', 'One two three four five extra invented words.', 'x'.repeat(100)])('blocks an unchecked reading: %s', async text => {
  const s = setup(); await start(s); await ask(s); s.content({ outputTranscription: { text }, ...sound }); await flush();
  expect(s.audio.clear).toHaveBeenCalled(); expect(s.audio.play).not.toHaveBeenCalled(); expect(s.state().message).toBe('Please read the reply on screen.');
  s.content(sound); await flush(); expect(s.audio.play).not.toHaveBeenCalled(); s.live.end();
});
it('accepts Devanagari digits, number commas, case, punctuation, spelling differences and one extra Latin word', async () => {
  const s = setup(); s.fetcher.mockImplementation(async path => path.toString().includes('/reply') ? Response.json({ text: 'Dosa costs ₹1,150.', language: 'en-IN' }) : Response.json({ token: 't', model: 'm', url: 'wss://live.example', expires_in: 60 }));
  await start(s); await ask(s); s.content({ outputTranscription: { text: 'DOSA cost ₹११५०.' }, ...sound }); await flush(); expect(s.audio.play).toHaveBeenCalledOnce();
  s.content({ outputTranscription: { text: ' Okay.' }, ...sound }); await flush(); expect(s.audio.play).toHaveBeenCalledTimes(2);
  s.content({ turnComplete: true }); await flush(); expect(s.audio.play).toHaveBeenCalledTimes(2); s.live.end();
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
  const s = setup(); s.send.mockResolvedValue(result); await start(s); await ask(s); s.content({ outputTranscription: { text: 'Dosa costs ₹150.' }, ...sound }); s.content({ turnComplete: true }); await flush();
  expect(s.state().state).toBe('speaking'); s.drain.resolve(); await flush(); expect(s.state().state).toBe('idle'); expect(s.audio.stop).toHaveBeenCalled();
  if (result.secondConfirmation) expect(s.state().message).toBe('Tap the button to confirm this order.');
});
it('times out listening after 45 seconds, resetting the clock when speech arrives', async () => {
  const s = setup(); await start(s); await flush(44_000); s.content({ inputTranscription: { text: 'hello' } }); await flush(); await flush(44_999); expect(s.state().state).toBe('listening');
  await flush(1); expect(s.state().state).toBe('idle'); expect(s.state().message).toBe('I didn’t hear anything. Tap the mic to try again, or type.');
});
it.each(['send', 'reply fetch'])('releases live resources at nine minutes with an unresolved %s', async stage => {
  const s = setup(); const turn = deferred<VoiceTurnResult>(); const response = deferred<Response>();
  if (stage === 'send') s.send.mockReturnValue(turn.promise);
  else s.fetcher.mockImplementation(async path => path.toString().includes('/reply') ? response.promise : Response.json({ token: 't', model: 'm', url: 'wss://live.example' }));
  await start(s); await nearCap(s); await ask(s); await flush(999);
  expect(s.state().state).toBe('thinking'); s.audio.clear.mockClear(); s.audio.stopWait.mockClear();
  await flush(1);
  expect(s.state().state).toBe('idle'); expect(s.status().live).toBe(false); expect(s.audio.stop).toHaveBeenCalledOnce(); expect(s.socket.close).toHaveBeenCalledOnce();
  expect(s.audio.clear).toHaveBeenCalledOnce(); expect(s.audio.stopWait).toHaveBeenCalled(); expect(s.send.mock.calls[0][1].aborted).toBe(false);
  if (stage === 'reply fetch') expect(s.fetcher.mock.calls.at(-1)?.[1]?.signal?.aborted).toBe(true);
  turn.resolve({ done: true }); response.resolve(Response.json({ text: 'Late reply.' })); await flush();
  expect(s.state().state).toBe('idle'); expect(s.audio.play).not.toHaveBeenCalled(); expect(s.onFallback).not.toHaveBeenCalled();
});
it('ends live voice after sixty seconds without aborting the running turn or sending the waiting one', async () => {
  const s = setup(); const turn = deferred<VoiceTurnResult>(); s.send.mockReturnValueOnce(turn.promise); await start(s); await ask(s);
  await ask(s, 'make it spicy', 'waiting'); await flush(59_999); expect(s.state().state).toBe('thinking');
  await flush(1);
  expect(s.state()).toMatchObject({ state: 'idle', level: 0, message: 'You can still type your message.' });
  expect(s.audio.stop).toHaveBeenCalledOnce(); expect(s.socket.close).toHaveBeenCalledOnce(); expect(s.send.mock.calls[0][1].aborted).toBe(false);
  turn.resolve({ done: true }); await flush(); expect(s.send).toHaveBeenCalledOnce(); expect(s.fetcher).toHaveBeenCalledTimes(2); expect(s.onFallback).not.toHaveBeenCalled();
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
  const s = setup(); await start(s); await ask(s); s.content(sound); s.content({ outputTranscription: { text: 'Dosa costs ₹150.' } }); await flush();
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
  const s = setup(); const first = deferred<VoiceTurnResult>(); s.send.mockReturnValueOnce(first.promise); await start(s); await ask(s, 'first', 'c1');
  await ask(s, 'cancelled', 'c2'); s.socket.receive({ toolCallCancellation: { ids: ['c2'] } }); await flush();
  await ask(s, 'last', 'c3'); first.resolve({ done: true }); await flush();
  expect(s.send.mock.calls.map(([input]) => input.text)).toEqual(['first', 'last']);
  expect(JSON.stringify(s.socket.sent)).not.toContain('"id":"c2"'); s.live.end();
});
it('ignores delivery of the same tool call ID, including while Genie is running', async () => {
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
  s.content({ inputTranscription: { text: 'yes' } }); s.call('yes', 'early-yes'); await flush(600); first.resolve({ done: true }); await flush();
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
  const s = setup(); s.bill.mockReturnValue('bill'); await start(s); s.mic(); s.call('yes', 'c1', 'ask_genie', false); await flush(); s.mic();
  s.content({ inputTranscription: { text: 'haan' } }); await flush(); s.mic(); s.content({ turnComplete: true }); await flush(600);
  expect(s.send).toHaveBeenCalledExactlyOnceWith({ text: 'yes', via: 'voice' }, expect.any(AbortSignal));
  expect(s.socket.sent.at(-1)).toEqual({ toolResponse: { functionResponses: [{ id: 'c1', name: 'ask_genie', response: { reply: 'Dosa costs ₹150.' } }] } }); s.live.end();
});
it('accepts a checked decimal number split immediately after its decimal point', async () => {
  const s = setup(); s.fetcher.mockImplementation(async path => path.toString().includes('/reply') ? Response.json({ text: 'Price ₹1.50.', language: 'en-IN' }) : Response.json({ token: 't', model: 'm', url: 'wss://live.example', expires_in: 60 }));
  await start(s); await ask(s); s.content({ outputTranscription: { text: 'Price ₹1.' }, ...sound }); await flush();
  s.content({ outputTranscription: { text: '50.' }, ...sound }); await flush(); expect(s.audio.play).toHaveBeenCalledTimes(2);
  s.content({ turnComplete: true }); await flush(); expect(s.audio.play).toHaveBeenCalledTimes(2); expect(s.state().message).toBe(''); s.live.end();
});

it('answers a repeated add after the reply without adding again, across immediate completions', async () => {
  const s = setup(); await start(s); await ask(s, 'ek aur add kar do');
  s.content({ outputTranscription: { text: 'Dosa costs ₹1' }, ...sound }); await flush();
  await flush(300); s.mic(); s.call('  EK   aur add kar do. ', 'repeat'); await flush();
  expect(s.send).toHaveBeenCalledExactlyOnceWith({ text: 'ek aur add kar do', via: 'voice' }, expect.any(AbortSignal));
  expect(s.socket.sent.at(-1)).toEqual({ toolResponse: { functionResponses: [{ id: 'repeat', name: 'ask_genie', response: { reply: 'Dosa costs ₹150.' } }] } });
  s.content({ outputTranscription: { text: 'Dosa costs ₹150.' }, ...sound }); s.content({ turnComplete: true }); await flush();
  expect(s.audio.play).toHaveBeenCalledTimes(2); expect(s.state().message).toBe('');
  s.drain.resolve(); await flush(); expect(s.state().state).toBe('listening'); s.live.end();
});
it('answers repeats held during Genie with the original reply, including a cancelled original', async () => {
  const s = setup(); const turn = deferred<VoiceTurnResult>(); s.send.mockReturnValueOnce(turn.promise);
  await start(s); await ask(s, 'ek aur add kar do');
  s.socket.receive({ toolCallCancellation: { ids: ['c1'] } });
  s.call('ek aur add kar do', 'repeat'); s.call('ek aur add kar do', 'repeat-2'); await flush();
  expect(s.send).toHaveBeenCalledOnce();
  turn.resolve({ done: true }); await flush();
  expect(s.send).toHaveBeenCalledOnce();
  expect(s.socket.sent.filter(value => 'toolResponse' in (value as object))).toEqual([
    { toolResponse: { functionResponses: [{ id: 'repeat', name: 'ask_genie', response: { reply: 'Dosa costs ₹150.' } }] } },
    { toolResponse: { functionResponses: [{ id: 'repeat-2', name: 'ask_genie', response: { reply: 'Dosa costs ₹150.' } }] } },
  ]);
  s.content({ outputTranscription: { text: 'Dosa costs ₹150.' }, ...sound }); await flush(); expect(s.audio.play).toHaveBeenCalledOnce();
  s.content({ turnComplete: true }); await flush(); expect(s.audio.play).toHaveBeenCalledOnce(); s.live.end();
});
it('answers both calls when a repeat arrives before the original reply', async () => {
  const s = setup(); const turn = deferred<VoiceTurnResult>(); s.send.mockReturnValueOnce(turn.promise);
  await start(s); await ask(s); s.call('dosa please', 'repeat'); await flush();
  turn.resolve({ done: true }); await flush();
  expect(s.send).toHaveBeenCalledOnce();
  expect(s.socket.sent.filter(value => 'toolResponse' in (value as object))).toEqual([
    { toolResponse: { functionResponses: [{ id: 'c1', name: 'ask_genie', response: { reply: 'Dosa costs ₹150.' } }] } },
    { toolResponse: { functionResponses: [{ id: 'repeat', name: 'ask_genie', response: { reply: 'Dosa costs ₹150.' } }] } },
  ]); s.live.end();
});
it.each([
  ['ek aur add kar do', false], ['ek aur add kar do', true], ['yes', false], ['yes', true],
] as const)('sends a true second "%s" with new transcription (first still running: %s)', async (text, running) => {
  const s = setup(); s.bill.mockReturnValue('bill'); const turn = deferred<VoiceTurnResult>(); if (running) s.send.mockReturnValueOnce(turn.promise);
  await start(s); await ask(s, text); await ask(s, text, 'second');
  if (running) { expect(s.send).toHaveBeenCalledOnce(); turn.resolve({ done: true }); await flush(); }
  expect(s.send.mock.calls.map(([input]) => input)).toEqual([
    { text, via: 'voice' }, { text, via: 'voice' },
  ]); s.live.end();
});

it.each(['unsure approval', 'failed turn', 'empty reply'])('answers a repeat with the same empty reply after %s', async reason => {
  const s = setup();
  if (reason === 'unsure approval') s.bill.mockReturnValue('bill');
  if (reason === 'failed turn') s.send.mockResolvedValue({ done: false });
  if (reason === 'empty reply') s.fetcher.mockImplementation(async path => path.toString().includes('/reply') ? Response.json({ text: '' }) : Response.json({ token: 't', model: 'm', url: 'wss://live.example' }));
  await start(s);
  if (reason === 'unsure approval') { s.call('yes'); await flush(2000); }
  else await ask(s);
  s.call(reason === 'unsure approval' ? 'yes' : 'dosa please', 'repeat'); await flush();
  expect(s.send).toHaveBeenCalledTimes(reason === 'unsure approval' ? 0 : 1);
  expect(s.socket.sent.at(-1)).toEqual({ toolResponse: { functionResponses: [{ id: 'repeat', name: 'ask_genie', response: { reply: '' } }] } });
  s.content(sound); await flush(); expect(s.audio.play).not.toHaveBeenCalled(); s.live.end();
});
it.each([false, true])('reuses an approving yes and keeps the terminal result (second confirmation: %s)', async secondConfirmation => {
  const s = setup(); s.bill.mockReturnValue('bill'); const turn = deferred<VoiceTurnResult>(); s.send.mockReturnValueOnce(turn.promise);
  await start(s); await ask(s, 'yes'); s.call('yes', 'repeat-before'); await flush();
  turn.resolve({ done: true, orderPlaced: !secondConfirmation, secondConfirmation }); await flush();
  s.call('yes', 'repeat-after'); await flush();
  expect(s.send).toHaveBeenCalledExactlyOnceWith({ text: 'yes', via: 'voice' }, expect.any(AbortSignal));
  expect(s.socket.sent.filter(value => 'toolResponse' in (value as object))).toHaveLength(3);
  expect(s.state().state).toBe('speaking'); expect(s.audio.drained).not.toHaveBeenCalled(); expect(s.socket.close).not.toHaveBeenCalled();
  s.content({ outputTranscription: { text: 'Dosa costs ₹150.' }, ...sound }); s.content({ turnComplete: true }); await flush();
  expect(s.audio.play).toHaveBeenCalledOnce(); expect(s.state().state).toBe('speaking');
  s.drain.resolve(); await flush(); expect(s.state().state).toBe('idle'); expect(s.socket.close).toHaveBeenCalledOnce();
  expect(s.state().message).toBe(secondConfirmation ? 'Tap the button to confirm this order.' : '');
});
it('keeps a genuine waiting utterance after repeats of the running call', async () => {
  const s = setup(); const turn = deferred<VoiceTurnResult>(); s.send.mockReturnValueOnce(turn.promise);
  await start(s); await ask(s, 'first'); s.call('first', 'repeat'); await flush(); await ask(s, 'next', 'next');
  turn.resolve({ done: true }); await flush();
  expect(s.send.mock.calls.map(([input]) => input.text)).toEqual(['first', 'next']);
  expect(JSON.stringify(s.socket.sent)).toContain('"id":"repeat"'); s.live.end();
});
it('adopts a cancelled turn even when the repeat arrives after its result', async () => {
  const s = setup(); const turn = deferred<VoiceTurnResult>(); s.send.mockReturnValueOnce(turn.promise);
  await start(s); await ask(s); s.socket.receive({ toolCallCancellation: { ids: ['c1'] } }); await flush();
  turn.resolve({ done: true }); await flush(); s.call('dosa please', 'repeat'); await flush();
  expect(s.send).toHaveBeenCalledOnce();
  expect(s.socket.sent.at(-1)).toEqual({ toolResponse: { functionResponses: [{ id: 'repeat', name: 'ask_genie', response: { reply: 'Dosa costs ₹150.' } }] } });
  s.content({ outputTranscription: { text: 'Dosa costs ₹150.' }, ...sound }); await flush(); expect(s.audio.play).toHaveBeenCalledOnce();
  s.content({ turnComplete: true }); await flush(); expect(s.audio.play).toHaveBeenCalledOnce(); s.live.end();
});
it.each([1000, 9000])('ignores turnComplete before a reply delayed by %s ms and before its first output', async delay => {
  const s = setup(); const turn = deferred<VoiceTurnResult>(); s.send.mockReturnValueOnce(turn.promise);
  await start(s); await ask(s); await flush(delay); expect(s.state().state).toBe('thinking');
  turn.resolve({ done: true }); await flush(); s.content({ turnComplete: true }); await flush();
  expect(s.audio.drained).not.toHaveBeenCalled();
  s.content({ outputTranscription: { text: 'Dosa costs ₹150.' }, ...sound }); await flush();
  expect(s.audio.play).toHaveBeenCalledOnce(); s.content({ turnComplete: true }); await flush();
  expect(s.audio.play).toHaveBeenCalledOnce(); s.drain.resolve(); await flush(); expect(s.state().state).toBe('listening'); expect(s.state().message).toBe(''); s.live.end();
});
it('stops waiting at eight seconds after handing over a reply, closes the gate and continues', async () => {
  const s = setup(); await start(s); await ask(s); s.content({ turnComplete: true }); await flush(7999);
  expect(s.state().state).toBe('speaking'); expect(s.state().message).toBe('');
  await flush(1); expect(s.state().message).toBe('Please read the reply on screen.');
  s.drain.resolve(); await flush(); expect(s.state().state).toBe('listening');
  s.content({ outputTranscription: { text: 'Dosa costs ₹150.' }, ...sound }); await flush(); expect(s.audio.play).not.toHaveBeenCalled(); s.live.end();
});
it.each(['transcription', 'audio'])('cancels the no-output timeout after receiving %s', async output => {
  const s = setup(); await start(s); await ask(s); await flush(7999);
  s.content(output === 'audio' ? sound : { outputTranscription: { text: 'Dosa costs ₹150.' } }); await flush(8001);
  expect(s.state().state).toBe('speaking'); expect(s.state().message).toBe(''); expect(s.audio.drained).not.toHaveBeenCalled(); s.live.end();
});
it.each(['interrupt', 'end', 'new turn'])('clears the no-output timer on %s', async action => {
  const s = setup(); await start(s); await ask(s); await flush(4000);
  if (action === 'interrupt') s.content({ interrupted: true });
  else if (action === 'end') s.live.end();
  else { s.send.mockReturnValue(new Promise(() => {})); await ask(s, 'another', 'another'); }
  await flush(4000); expect(s.state().message).toBe(''); expect(s.audio.drained).not.toHaveBeenCalled(); s.live.end();
});

it.each([
  ['Your order is placed.', 'Yes, confirm the order.'],
  ['Your dosa is added to the cart.', 'Your dosa is added okay sure.'],
  ['Your dosa is added to the cart and the delivery partner will bring it to your door in thirty minutes.', 'Okay sure your dosa is added to the cart.'],
  ['One two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen.', 'One two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen okay thanks.'],
  ['One two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty.', 'One two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty okay thanks.'],
  ['Dosa costs ₹1,150.', 'DOSA cost ₹११५०. Thanks.'],
])('blocks Latin words outside the reply: %s → %s', async (reply, spoken) => {
  const s = setup(); s.fetcher.mockImplementation(async path => path.toString().includes('/reply') ? Response.json({ text: reply }) : Response.json({ token: 't', model: 'm', url: 'wss://live.example' }));
  await start(s); await ask(s); s.content({ outputTranscription: { text: spoken }, ...sound }); await flush();
  expect(s.audio.play).not.toHaveBeenCalled(); expect(s.state().message).toBe('Please read the reply on screen.'); s.live.end();
});
it.each([
  ['Add kar diya. Total ₹138.', 'Add kr diya. Total 138 rupaye.'],
  ['Add kar diya. Total 138 rupaye.', 'Add kr diya. Total ₹138.'],
  ['Total 138 rupaye.', 'Total ₹138.'],
  ['138 rupaye.', '₹138.'],
  ['Total 138 rupaye.', 'Total 138 rupees.'],
  ['Total 138 rupees.', 'Total 138 rupaye.'],
  ['Total 138 rupaye. Delivery 20 rupaye.', 'Total 138 rupees. Delivery 20 rupees.'],
  ['Total ₹138. Delivery ₹20.', 'Total 138 rupaye. Delivery 20 rupees.'],
  ['Add kar diya.', 'add कर diya.'],
  ['Dosa mile. Pehla order ready hai.', 'Dosa mile.Pehla order ready hai.'],
])('allows normal spelling and transcription: %s → %s', async (reply, spoken) => {
  const s = setup(); s.fetcher.mockImplementation(async path => path.toString().includes('/reply') ? Response.json({ text: reply }) : Response.json({ token: 't', model: 'm', url: 'wss://live.example' }));
  await start(s); await ask(s); s.content({ outputTranscription: { text: spoken }, ...sound }); s.content({ turnComplete: true }); await flush();
  expect(s.audio.play).toHaveBeenCalledOnce(); expect(s.state().message).toBe(''); s.live.end();
});
it('tolerates an unfinished last word and pieces splitting words and sentence boundaries', async () => {
  const s = setup(); s.fetcher.mockImplementation(async path => path.toString().includes('/reply') ? Response.json({ text: 'Please confirm your order. Dosa mile. Pehla order ready hai.' }) : Response.json({ token: 't', model: 'm', url: 'wss://live.example' }));
  await start(s); await ask(s);
  for (const text of ['Okay please con', 'firm your or', 'der. Dosa mi', 'le.Peh', 'la order ready hai.']) {
    s.content({ outputTranscription: { text }, ...sound }); await flush(); expect(s.state().message).toBe('');
  }
  s.content({ turnComplete: true }); await flush(); expect(s.audio.play).toHaveBeenCalledTimes(5); expect(s.state().message).toBe(''); s.live.end();
});

it.each([
  ['Your dosa is ready and waiting at the restaurant now.', 'Your dosa is ready and', 'recover'],
  ['Your dosa is ready and waiting at the restaurant now.', 'Your dosa is ready and waiting', 'recover'],
  ['आपका डोसा तैयार है और खाना घर पर जल्दी आएगा।', 'आपका डोसा तैयार है और', 'recover'],
  ['आपका डोसा तैयार है और खाना घर पर जल्दी आएगा।', 'आपका डोसा तैयार है और खाना', 'recover'],
  ['Your dosa is ready and waiting at the restaurant now.', '', 'fallback'],
  ['Your dosa is ready and waiting at the restaurant now.', 'Your dosa is ready and waiting at the restaurant', 'recover'],
  ['Your dosa is ready and waiting at the restaurant now.', 'Your your your your your your your your', 'fallback'],
])('checks reading coverage only at completion: %s → %s (%s)', async (reply, spoken, outcome) => {
  const s = setup(); s.fetcher.mockImplementation(async path => path.toString().includes('/reply') ? Response.json({ text: reply }) : Response.json({ token: 't', model: 'm', url: 'wss://live.example' }));
  await start(s); await ask(s); s.content({ outputTranscription: { text: spoken }, ...sound }); await flush();
  expect(s.audio.play).toHaveBeenCalledTimes(outcome === 'recover' ? 1 : 0); expect(s.state().message).toBe(spoken.startsWith('Your your') ? 'Please read the reply on screen.' : '');
  s.content({ turnComplete: true }); await flush();
  expect(s.audio.play).toHaveBeenCalledTimes(outcome === 'fallback' ? 0 : 1);
  expect(s.state().message).toBe(outcome === 'fallback' ? 'Please read the reply on screen.' : '');
  s.drain.resolve(); await flush();
  if (outcome === 'recover') {
    expect(s.socket.sent.at(-1)).toEqual({ realtimeInput: { text: '[GENIE REPLY] ' + reply } });
    expect(s.state().state).toBe('speaking');
    s.content({ outputTranscription: { text: reply }, ...sound }); s.content({ turnComplete: true }); await flush();
    expect(s.audio.play).toHaveBeenCalledTimes(2);
  }
  expect(s.state().state).toBe('listening');
  expect(s.state().message).toBe(outcome === 'fallback' ? 'Please read the reply on screen.' : ''); s.live.end();
});
it.each(['server', 'tap'])('does not warn about an incomplete reading interrupted by %s', async action => {
  const s = setup(); await start(s); await ask(s); s.content({ outputTranscription: { text: 'Dosa' }, ...sound }); await flush();
  if (action === 'tap') s.live.tap(); else s.content({ interrupted: true });
  s.content({ turnComplete: true }); s.drain.resolve(); await flush(8000);
  expect(s.state().state).toBe('listening'); expect(s.state().message).toBe(''); s.live.end();
});

it('gives a cached repeat its own eight-second output wait', async () => {
  const s = setup(); await start(s); await ask(s); await flush(4000); s.call('dosa please', 'repeat'); await flush(7999);
  expect(s.state().message).toBe(''); expect(s.audio.drained).not.toHaveBeenCalled();
  await flush(1); expect(s.state().message).toBe('Please read the reply on screen.'); s.live.end();
});
it('does not finish a repeated terminal reading when the previous playback drains', async () => {
  const s = setup(); s.send.mockResolvedValue({ done: true, orderPlaced: true }); await start(s); await ask(s);
  s.content({ outputTranscription: { text: 'Dosa costs ₹150.' }, ...sound }); s.content({ turnComplete: true }); await flush();
  s.call('dosa please', 'repeat'); await flush(); s.drain.resolve(); await flush();
  expect(s.state().state).toBe('speaking'); expect(s.socket.close).not.toHaveBeenCalled();
  s.content({ outputTranscription: { text: 'Dosa costs ₹150.' }, ...sound }); s.content({ turnComplete: true }); await flush();
  expect(s.send).toHaveBeenCalledOnce(); expect(s.audio.play).toHaveBeenCalledTimes(2); expect(s.state().state).toBe('idle');
});
it.each([{ done: true, orderPlaced: true }, { done: true, secondConfirmation: true }])('preserves the screen fallback when a terminal reply times out: %j', async result => {
  const s = setup(); s.send.mockResolvedValue(result); await start(s); await ask(s); await flush(8000);
  s.drain.resolve(); await flush(); expect(s.state().state).toBe('idle'); expect(s.state().message).toBe('Please read the reply on screen.');
});

it('holds approval through completion and 600 quiet ms, joining a late refusal to the same sentence', async () => {
  const s = setup(); s.bill.mockReturnValue('bill'); await start(s);
  s.content({ inputTranscription: { text: 'yes' } }); s.call('yes');
  await flush(599); expect(s.send).not.toHaveBeenCalled();
  s.content({ inputTranscription: { text: ' but do not order' } });
  await flush(599); expect(s.send).not.toHaveBeenCalled();
  await flush(1);
  expect(s.send).toHaveBeenCalledExactlyOnceWith({ text: 'yes but do not order', via: 'voice' }, expect.any(AbortSignal));
  s.live.end();
});
it('requires completion before approval and gives up after two seconds', async () => {
  const s = setup(); s.bill.mockReturnValue('bill'); await start(s);
  s.content({ inputTranscription: { text: 'yes' } }); s.call('yes', 'c1', 'ask_genie', false);
  await flush(1999); expect(s.send).not.toHaveBeenCalled();
  await flush(1); expect(s.send).not.toHaveBeenCalled(); expect(s.state().message).toMatch(/not sure I heard/);
  s.content({ turnComplete: true }); await flush(600); expect(s.send).not.toHaveBeenCalled(); s.live.end();
});
it('reuses the first reply for differently worded calls without new user transcription', async () => {
  const s = setup(); await start(s); await ask(s, 'add dosa');
  s.call('please add one dosa', 'repeat'); await flush();
  expect(s.send).toHaveBeenCalledExactlyOnceWith({ text: 'add dosa', via: 'voice' }, expect.any(AbortSignal));
  expect(s.socket.sent.at(-1)).toEqual({ toolResponse: { functionResponses: [{ id: 'repeat', name: 'ask_genie', response: { reply: 'Dosa costs ₹150.' } }] } }); s.live.end();
});
it.each([false, true])('attaches late input to the called utterance (call had no transcript: %s)', async missing => {
  const s = setup(); await start(s);
  if (!missing) s.content({ inputTranscription: { text: 'add ' } });
  s.call('add dosa', 'c1', 'ask_genie', missing); await flush();
  s.content({ inputTranscription: { text: missing ? 'add dosa' : 'dosa' } });
  s.call('one dosa please', 'repeat'); await flush();
  expect(s.send).toHaveBeenCalledOnce(); expect(s.state().heard).toBe('add dosa'); s.live.end();
});
it.each(['', 'please '])('keeps post-completion transcription and repeat calls in the dispatched utterance without new mic speech: %j', async prefix => {
  const s = setup(); await start(s);
  if (prefix) s.content({ inputTranscription: { text: prefix } });
  s.call('add one more'); await flush();
  s.mic(.04); s.content({ inputTranscription: { text: 'add one more' }, turnComplete: true }); await flush();
  expect(s.state().heard).toBe(prefix + 'add one more');
  s.call('add one more', 'repeat'); await flush();
  expect(s.send).toHaveBeenCalledExactlyOnceWith({ text: 'add one more', via: 'voice' }, expect.any(AbortSignal));
  expect(s.socket.sent.at(-1)).toEqual({ toolResponse: { functionResponses: [{ id: 'repeat', name: 'ask_genie', response: { reply: 'Dosa costs ₹150.' } }] } });
  s.live.tap(); s.mic(.041); s.content({ inputTranscription: { text: 'add one more' }, turnComplete: true }); await flush();
  expect(s.send.mock.calls.map(([input]) => input.text)).toEqual(['add one more', 'add one more']); s.live.end();
});
it.each([
  ['add a dosa', 'no', 'no', false],
  ['add a dosa', 'yes', 'add a dosa', true],
  ['yes', 'make it spicy', 'make it spicy', false],
  ['no', 'make it spicy', 'make it spicy', false],
  ['yes', 'no', 'no', false],
  ['no', 'yes', 'no', true],
])('keeps approval answers separate while waiting: %s then %s', async (waiting, next, expected, unsure) => {
  const s = setup(); const first = deferred<VoiceTurnResult>(); s.send.mockReturnValueOnce(first.promise); await start(s); await ask(s, 'first');
  await ask(s, waiting, 'waiting'); await ask(s, next, 'last');
  expect(s.state().message).toBe(unsure ? "I'm not sure I heard you. Tap the button to order, or say it again." : '');
  first.resolve({ done: true }); await flush();
  expect(s.send.mock.calls.map(([input]) => input.text)).toEqual(['first', expected]); s.live.end();
});
it('drops whole sentences from the start to keep a joined message within 500 characters', async () => {
  const s = setup(); const first = deferred<VoiceTurnResult>(); s.send.mockReturnValueOnce(first.promise); await start(s); await ask(s, 'first');
  await ask(s, 'a'.repeat(250) + '?', 'older'); await ask(s, 'b'.repeat(245) + '!', 'middle'); await ask(s, 'make it spicy', 'last');
  first.resolve({ done: true }); await flush();
  expect(s.send.mock.calls.map(([input]) => input.text)).toEqual(['first', 'b'.repeat(245) + '. make it spicy']); s.live.end();
});
it('never interprets joined words as approval even if their concatenation reads as yes', async () => {
  const s = setup(); const first = deferred<VoiceTurnResult>(); s.send.mockReturnValueOnce(first.promise); await start(s); await ask(s, 'first');
  await ask(s, 'go', 'waiting'); await ask(s, 'ahead', 'last'); s.bill.mockReturnValue('new-bill');
  first.resolve({ done: true }); await flush();
  expect(s.send.mock.calls.map(([input]) => input.text)).toEqual(['first', 'go. ahead']); s.live.end();
});
it.each(['yes', 'no'])('keeps the independent spoken %s separate even when its tool argument is an ordinary sentence', async answer => {
  const s = setup(); const first = deferred<VoiceTurnResult>(); s.send.mockReturnValueOnce(first.promise); await start(s); await ask(s, 'first'); await ask(s, 'add a dosa', 'waiting');
  s.mic(); s.content({ inputTranscription: { text: answer } }); s.call('make it spicy', 'last'); await flush();
  if (answer === 'yes') expect(s.state().message).toMatch(/not sure I heard/);
  first.resolve({ done: true }); await flush();
  expect(s.send.mock.calls.map(([input]) => input.text)).toEqual(['first', answer === 'yes' ? 'add a dosa' : 'no']); s.live.end();
});
it('drops a new approval while speech is waiting even if the running turn finishes during its quiet interval', async () => {
  const s = setup(); const first = deferred<VoiceTurnResult>(), second = deferred<VoiceTurnResult>();
  s.bill.mockReturnValue('bill'); s.send.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  await start(s); await ask(s, 'first'); await ask(s, 'add a dosa', 'waiting');
  s.mic(); s.content({ inputTranscription: { text: 'yes' } }); s.call('yes', 'approval'); await flush(100);
  expect(s.state().message).toMatch(/not sure I heard/);
  first.resolve({ done: true }); await flush(600); second.resolve({ done: true }); await flush();
  expect(s.send.mock.calls.map(([input]) => input.text)).toEqual(['first', 'add a dosa']);
  expect(s.socket.sent.filter(value => JSON.stringify(value).includes('"id":"approval"'))).toEqual([
    { toolResponse: { functionResponses: [{ id: 'approval', name: 'ask_genie', response: { reply: '' } }] } },
  ]); s.live.end();
});
it.each([{ text: 'typed change', via: 'typed' as const }, { choose_dish_id: 'dosa', via: 'typed' as const }])('does not join queued speech with turn(input): %j', async input => {
  const s = setup(); const first = deferred<VoiceTurnResult>(); s.send.mockReturnValueOnce(first.promise); await start(s); await ask(s, 'first');
  await ask(s, 'add a dosa', 'waiting'); s.live.turn(input); await flush(); first.resolve({ done: true }); await flush();
  expect(s.send.mock.calls.map(([value]) => value)).toEqual([{ text: 'first', via: 'voice' }, input]); s.live.end();
});
it('does not join new speech to a queued typed message', async () => {
  const s = setup(); const first = deferred<VoiceTurnResult>(); s.send.mockReturnValueOnce(first.promise); await start(s); await ask(s, 'first');
  s.live.turn({ text: 'typed change', via: 'typed' }); await ask(s, 'make it spicy', 'last'); first.resolve({ done: true }); await flush();
  expect(s.send.mock.calls.map(([input]) => input.text)).toEqual(['first', 'make it spicy']); s.live.end();
});
it('sends ordinary messages immediately, before completion and quiet time', async () => {
  const s = setup(); s.bill.mockReturnValue('bill'); await start(s);
  s.content({ inputTranscription: { text: 'find dosa' } }); s.call('find dosa', 'c1', 'ask_genie', false); await flush();
  expect(s.send).toHaveBeenCalledExactlyOnceWith({ text: 'find dosa', via: 'voice' }, expect.any(AbortSignal)); s.live.end();
});

it('plays following audio on arrival after the first on-track piece', async () => {
  const s = setup(); await start(s); await ask(s);
  s.content({ outputTranscription: { text: 'Dosa ' } }); s.content(sound); await flush();
  expect(s.audio.play.mock.calls).toEqual([['AQI=']]);
  s.content({ outputTranscription: { text: 'costs ₹150.' }, modelTurn: { parts: [{ inlineData: { data: 'AgM=' } }] } }); await flush();
  expect(s.audio.play.mock.calls).toEqual([['AQI='], ['AgM=']]); expect(s.audio.drained).not.toHaveBeenCalled();
  s.content({ turnComplete: true }); await flush();
  expect(s.audio.play.mock.calls).toEqual([['AQI='], ['AgM=']]); expect(s.audio.drained).toHaveBeenCalledOnce(); s.live.end();
});
it('plays nothing when audio arrives without any transcription', async () => {
  const s = setup(); await start(s); await ask(s); s.content(sound); await flush();
  expect(s.audio.play).not.toHaveBeenCalled();
  s.content({ turnComplete: true }); await flush();
  expect(s.audio.play).not.toHaveBeenCalled(); expect(s.state().message).toBe('Please read the reply on screen.'); s.live.end();
});
it.each([
  ['Your order is not placed.', 'Your order is placed.'],
  ['Total 138 rupaye.', 'Total ek sau aath rupaye.'],
])('drops held and queued sound for a dangerous reading: %s → %s', async (reply, spoken) => {
  const s = setup(); s.fetcher.mockImplementation(async path => path.toString().includes('/reply') ? Response.json({ text: reply }) : Response.json({ token: 't', model: 'm', url: 'wss://live.example' }));
  await start(s); await ask(s); s.content(sound); s.audio.clear.mockClear();
  s.content({ outputTranscription: { text: spoken } }); await flush();
  expect(s.audio.play).not.toHaveBeenCalled(); expect(s.audio.clear).toHaveBeenCalledOnce();
  s.content(sound); s.content({ turnComplete: true }); await flush(); expect(s.audio.play).not.toHaveBeenCalled(); expect(s.state().message).toBe('Please read the reply on screen.'); s.live.end();
});
it.each([['1', '38'], ['one hundred', ' thirty eight']])('releases sound while an on-track number is split: %s | %s', async (first, last) => {
  const s = setup(); s.fetcher.mockImplementation(async path => path.toString().includes('/reply') ? Response.json({ text: 'Total 138 rupaye.' }) : Response.json({ token: 't', model: 'm', url: 'wss://live.example' }));
  await start(s); await ask(s); s.content(sound);
  s.content({ outputTranscription: { text: 'Total ' + first } }); await flush(); expect(s.audio.play).toHaveBeenCalledOnce();
  s.content({ outputTranscription: { text: last } }); await flush(); expect(s.audio.play).toHaveBeenCalledOnce();
  s.content({ outputTranscription: { text: ' rupaye.' } }); await flush(); expect(s.audio.play).toHaveBeenCalledOnce();
  s.content({ turnComplete: true }); await flush(); expect(s.audio.play).toHaveBeenCalledOnce(); s.live.end();
});
it.each([
  ['Your dosa is ready. Total ₹138.', ['Your dosa ', 'is ready. Total one hundred thirty eight ', 'rupees.']],
  ['Add kar diya. Total 138 rupaye.', ['Add kar ', 'diya. Total one hundred thirty eight ', 'rupaye.']],
  ['कार्ट में जोड़ दिया। कुल 92 रुपये।', ['कार्ट में ', 'जोड़ दिया। कुल बानवे ', 'रुपये।']],
])('releases checked frames in the measured order: %s', async (reply, pieces) => {
  const s = setup(); s.fetcher.mockImplementation(async path => path.toString().includes('/reply') ? Response.json({ text: reply }) : Response.json({ token: 't', model: 'm', url: 'wss://live.example' }));
  await start(s); await ask(s);
  s.content({ outputTranscription: { text: pieces[0] } }); s.content(sound); await flush(1000);
  expect(s.audio.play).toHaveBeenCalledOnce();
  s.content({ outputTranscription: { text: pieces[1] } }); s.content({ modelTurn: { parts: [{ inlineData: { data: 'AgM=' } }] } }); await flush(1000);
  expect(s.audio.drained).not.toHaveBeenCalled();
  s.content({ outputTranscription: { text: pieces[2] } }); await flush();
  expect(s.audio.play.mock.calls).toEqual([['AQI='], ['AgM=']]);
  expect(s.state().message).toBe(''); expect(s.audio.drained).not.toHaveBeenCalled();
  s.content({ turnComplete: true }); await flush(); expect(s.audio.drained).toHaveBeenCalledOnce(); s.live.end();
});

it('refuses completion too late to fit the quiet interval within two seconds', async () => {
  const s = setup(); s.bill.mockReturnValue('bill'); await start(s);
  s.content({ inputTranscription: { text: 'yes' } }); s.call('yes', 'c1', 'ask_genie', false);
  await flush(1999); s.content({ turnComplete: true }); await flush(599); expect(s.send).not.toHaveBeenCalled();
  await flush(1); expect(s.send).not.toHaveBeenCalled(); expect(s.state().message).toMatch(/not sure I heard/); s.live.end();
});
it.each(['new bill', 'no bill'])('checks the original bill again after the quiet interval: %s', async change => {
  const s = setup(); s.bill.mockReturnValue('bill'); await start(s);
  s.content({ inputTranscription: { text: 'yes' } }); s.call('yes'); await flush(599);
  s.bill.mockReturnValue(change === 'new bill' ? 'new' : undefined); await flush(1);
  expect(s.send).not.toHaveBeenCalled(); expect(s.state().message).toMatch(/not sure I heard/); s.live.end();
});
it('holds an utterance whose earlier transcription was yes even after its wording changes', async () => {
  const s = setup(); s.bill.mockReturnValue('bill'); await start(s);
  s.content({ inputTranscription: { text: 'yes' } }); s.content({ inputTranscription: { text: ' but do not order' } }); s.call('please order', 'c1', 'ask_genie', false);
  await flush(300); expect(s.send).not.toHaveBeenCalled();
  s.content({ turnComplete: true }); await flush(600);
  expect(s.send).toHaveBeenCalledExactlyOnceWith({ text: 'yes but do not order', via: 'voice' }, expect.any(AbortSignal)); s.live.end();
});
it('requires both the full transcript and the tool text to approve', async () => {
  const s = setup(); s.bill.mockReturnValue('bill'); await start(s);
  s.content({ inputTranscription: { text: 'yes' } }); s.call('maybe'); await flush(600);
  expect(s.send).not.toHaveBeenCalled(); expect(s.state().message).toMatch(/not sure I heard/); s.live.end();
});
it('holds a transcription-only approval through completion and late pieces', async () => {
  const s = setup(); s.bill.mockReturnValue('bill'); await start(s);
  s.content({ inputTranscription: { text: 'yes' } }); s.content({ turnComplete: true }); await flush(599);
  s.content({ inputTranscription: { text: ' but wait' } }); await flush(600);
  expect(s.send).toHaveBeenCalledExactlyOnceWith({ text: 'yes but wait', via: 'voice' }, expect.any(AbortSignal)); s.live.end();
});
it.each(['typed turn', 'cancellation', 'end'])('discards an unsent approval and its timers on %s', async action => {
  const s = setup(); s.bill.mockReturnValue('bill'); await start(s);
  s.content({ inputTranscription: { text: 'yes' } }); s.call('yes'); await flush(100);
  if (action === 'typed turn') s.live.turn({ text: 'find dosa', via: 'typed' });
  else if (action === 'cancellation') s.socket.receive({ toolCallCancellation: { ids: ['c1'] } });
  else s.live.end();
  await flush(2000);
  expect(s.send.mock.calls.map(([input]) => input.text)).toEqual(action === 'typed turn' ? ['find dosa'] : []);
  expect(s.state().message).toBe(''); s.live.end();
});

it('times out a transcription-only yes when neither a call nor completion arrives', async () => {
  const s = setup(); s.bill.mockReturnValue('bill'); await start(s);
  s.content({ inputTranscription: { text: 'yes' } }); await flush(1999);
  expect(s.send).not.toHaveBeenCalled(); expect(s.state().message).toBe('');
  await flush(1); expect(s.state().message).toMatch(/not sure I heard/);
  s.content({ turnComplete: true }); s.call('yes'); await flush(600); expect(s.send).not.toHaveBeenCalled(); s.live.end();
});
it('does not restart the completion deadline when the approval call arrives late', async () => {
  const s = setup(); s.bill.mockReturnValue('bill'); await start(s);
  s.content({ inputTranscription: { text: 'yes' } }); await flush(1900);
  s.call('yes', 'c1', 'ask_genie', false); await flush(100);
  expect(s.send).not.toHaveBeenCalled(); expect(s.state().message).toMatch(/not sure I heard/); s.live.end();
});
it('does not restart the quiet interval for duplicate completions or repeat calls', async () => {
  const s = setup(); s.bill.mockReturnValue('bill'); await start(s);
  s.content({ inputTranscription: { text: 'yes' } }); s.call('yes'); await flush(200);
  s.call('please order it', 'repeat'); await flush(399); expect(s.send).not.toHaveBeenCalled(); await flush(1);
  expect(s.send).toHaveBeenCalledExactlyOnceWith({ text: 'yes', via: 'voice' }, expect.any(AbortSignal)); s.live.end();
});
it('does not fall back to a held transcript after an invalid function call', async () => {
  const s = setup(); s.bill.mockReturnValue('bill'); await start(s);
  s.content({ inputTranscription: { text: 'yes' } }); s.call('yes', 'bad', 'place_order'); await flush(2000);
  expect(s.send).not.toHaveBeenCalled(); s.live.end();
});

it('starts fresh approval timers after an invalid call discards the earlier hold', async () => {
  const s = setup(); s.bill.mockReturnValue('bill'); await start(s);
  s.content({ inputTranscription: { text: 'yes' } }); s.call('yes', 'bad', 'place_order', false); await flush();
  s.call('yes', 'valid', 'ask_genie', false); await flush(2000);
  expect(s.send).not.toHaveBeenCalled(); expect(s.state().message).toMatch(/not sure I heard/); s.live.end();
});

it('keeps a refusal arriving 300 ms after yes in the same approval', async () => {
  const s = setup(); s.bill.mockReturnValue('bill'); await start(s);
  s.content({ inputTranscription: { text: 'yes' } }); s.call('yes'); await flush(300);
  expect(s.send).not.toHaveBeenCalled();
  s.content({ inputTranscription: { text: ' but do not order' } }); await flush(599);
  expect(s.send).not.toHaveBeenCalled();
  await flush(1);
  expect(s.send).toHaveBeenCalledExactlyOnceWith({ text: 'yes but do not order', via: 'voice' }, expect.any(AbortSignal)); s.live.end();
});
it('restarts the 600 ms quiet interval on microphone speech above 0.15', async () => {
  const s = setup(); s.bill.mockReturnValue('bill'); await start(s);
  s.content({ inputTranscription: { text: 'yes' } }); s.call('yes'); await flush(500);
  s.mic(.151); await flush(500); s.mic(.15); await flush(99);
  expect(s.send).not.toHaveBeenCalled();
  await flush(1); expect(s.send).toHaveBeenCalledOnce(); s.live.end();
});
it('keeps the two-second limit even after completion when microphone speech continues', async () => {
  const s = setup(); s.bill.mockReturnValue('bill'); await start(s);
  s.content({ inputTranscription: { text: 'yes' } }); s.call('yes');
  for (let i = 0; i < 3; i++) { await flush(500); s.mic(.2); }
  await flush(499); expect(s.send).not.toHaveBeenCalled();
  await flush(1); expect(s.send).not.toHaveBeenCalled(); expect(s.state().message).toMatch(/not sure I heard/);
  s.content({ turnComplete: true }); s.call('yes', 'repeat'); await flush(1000);
  expect(s.send).not.toHaveBeenCalled(); s.live.end();
});
it('releases early audio after one piece and clears it on a later violation', async () => {
  const s = await readingReply('Your order is not placed.');
  s.content(sound); s.content({ outputTranscription: { text: 'Your order ' } }); await flush();
  expect(s.audio.play).toHaveBeenCalledOnce();
  s.content({ outputTranscription: { text: 'is placed.' } }); await flush();
  s.content({ turnComplete: true }); await flush();
  expect(s.audio.play).toHaveBeenCalledOnce(); expect(s.state().message).toBe('Please read the reply on screen.'); s.live.end();
});
it('releases early frames after one on-track piece, preserving frame order', async () => {
  const s = await readingReply('Your order is not placed.');
  s.content(sound); s.content({ outputTranscription: { text: 'Your order ' } });
  s.content({ modelTurn: { parts: [{ inlineData: { data: 'AgM=' } }] } }); await flush();
  expect(s.audio.play.mock.calls).toEqual([['AQI='], ['AgM=']]);
  s.content({ outputTranscription: { text: 'is not placed.' } }); await flush();
  expect(s.audio.play.mock.calls).toEqual([['AQI='], ['AgM=']]); s.live.end();
});
it('releases early audio immediately after just one fully checked piece', async () => {
  const s = await readingReply('Your order is not placed.');
  s.content(sound); s.content({ outputTranscription: { text: 'Your order is not placed.' } }); await flush();
  expect(s.audio.play).toHaveBeenCalledOnce();
  s.content({ turnComplete: true }); await flush(); expect(s.audio.play).toHaveBeenCalledOnce(); s.live.end();
});
it.each([
  ['कार्ट में 1 × पनीर टिक्का है। अभी ऑर्डर नहीं हुआ है।', 'Cart mein one chicken tikka hai. Abhi order nahi hua hai.'],
  ['Your order is not placed.', 'Your order is not placed. ৯৯৯ rupees'],
])('rejects the reviewer’s unsafe reading without playback: %s', async (reply, spoken) => {
  const s = await readingReply(reply); s.content(sound);
  s.content({ outputTranscription: { text: spoken } }); s.content({ turnComplete: true }); await flush();
  expect(s.audio.play).not.toHaveBeenCalled(); expect(s.state().message).toBe('Please read the reply on screen.'); s.live.end();
});
it.each([{ done: true }, { done: true, orderPlaced: true }, { done: true, secondConfirmation: true }])('reads the unfinished sentence once, with terminal behavior after recovery: %j', async result => {
  const s = await readingReply('Added paneer. Total 108 rupaye. Confirm karein?', result);
  s.content({ outputTranscription: { text: 'Added paneer. Total' }, ...sound }); s.content({ turnComplete: true }); await flush();
  expect(s.audio.play).toHaveBeenCalledOnce(); expect(s.state().message).toBe('');
  expect(s.socket.sent.filter(value => 'text' in ((value as { realtimeInput?: object }).realtimeInput ?? {}))).toHaveLength(1);
  s.drain.resolve(); await flush();
  expect(s.socket.sent.at(-1)).toEqual({ realtimeInput: { text: '[GENIE REPLY] Total 108 rupaye. Confirm karein?' } });
  expect(s.socket.close).not.toHaveBeenCalled(); expect(s.state().state).toBe('speaking');
  s.content({ outputTranscription: { text: 'Total one hundredeight rupaye. Confirm karein?' }, ...sound }); s.content({ turnComplete: true }); await flush();
  expect(s.send).toHaveBeenCalledOnce(); expect(s.audio.play).toHaveBeenCalledTimes(2);
  expect(s.state().state).toBe(result.orderPlaced || result.secondConfirmation ? 'idle' : 'listening');
  expect(s.state().message).toBe(result.secondConfirmation ? 'Tap the button to confirm this order.' : ''); s.live.end();
});
it('falls back only after the one recovery also ends early', async () => {
  const s = await readingReply('Added paneer. Total 108 rupaye. Confirm karein?');
  s.content({ outputTranscription: { text: 'Added paneer.' }, ...sound }); s.content({ turnComplete: true }); s.drain.resolve(); await flush();
  expect(s.socket.sent.at(-1)).toEqual({ realtimeInput: { text: '[GENIE REPLY] Total 108 rupaye. Confirm karein?' } });
  s.content({ outputTranscription: { text: 'Total one hundredeight rupaye.' }, ...sound }); s.content({ turnComplete: true }); await flush();
  expect(s.state().message).toBe('Please read the reply on screen.');
  expect(s.socket.sent.filter(value => 'text' in ((value as { realtimeInput?: object }).realtimeInput ?? {}))).toHaveLength(2); s.live.end();
});
it('gives the recovery its own eight-second no-output timer', async () => {
  const s = await readingReply('Added paneer. Total 108 rupaye.');
  s.content({ outputTranscription: { text: 'Added paneer.' }, ...sound }); s.content({ turnComplete: true }); await flush(7000);
  s.drain.resolve(); await flush(7999); expect(s.state().message).toBe('');
  await flush(1); expect(s.state().message).toBe('Please read the reply on screen.'); s.live.end();
});
it('recovers a missing final short word even when it fits the slip allowance', async () => {
  const s = await readingReply('Paneer is ready now.');
  s.content({ outputTranscription: { text: 'Paneer is ready.' }, ...sound }); s.content({ turnComplete: true }); s.drain.resolve(); await flush();
  expect(s.socket.sent.at(-1)).toEqual({ realtimeInput: { text: '[GENIE REPLY] Paneer is ready now.' } });
  expect(s.state().state).toBe('speaking'); s.live.end();
});
it('applies the checker again to the recovery', async () => {
  const s = await readingReply('Added paneer. Total 108 rupaye.');
  s.content({ outputTranscription: { text: 'Added paneer.' }, ...sound }); s.content({ turnComplete: true }); s.drain.resolve(); await flush();
  s.audio.play.mockClear();
  s.content({ outputTranscription: { text: 'Total 999 rupaye.' }, ...sound }); s.content({ turnComplete: true }); await flush();
  expect(s.audio.play).not.toHaveBeenCalled(); expect(s.state().message).toBe('Please read the reply on screen.'); s.live.end();
});
it.each(['before drain', 'during recovery'])('cancels recovery on interruption %s', async when => {
  const s = await readingReply('Added paneer. Total 108 rupaye.');
  s.content({ outputTranscription: { text: 'Added paneer.' }, ...sound }); s.content({ turnComplete: true }); await flush();
  if (when === 'during recovery') { s.drain.resolve(); await flush(); }
  s.content({ interrupted: true }); await flush(); s.drain.resolve(); await flush(8000);
  expect(s.socket.sent.filter(value => 'text' in ((value as { realtimeInput?: object }).realtimeInput ?? {}))).toHaveLength(when === 'before drain' ? 1 : 2);
  expect(s.state().state).toBe('listening'); expect(s.state().message).toBe(''); s.live.end();
});

const greeting = { english: 'Hello Asha, how can I help?', hindi: 'नमस्ते आशा, क्या खाएँगी?' };
async function greet(s: Setup) {
  s.live.start(); await flush(); s.socket.onopen?.(); s.socket.receive({ setupComplete: {} }); await flush();
}
it.each(['en-IN', 'hi-IN'])('reads the greeting in %s through the checked reply gate without sending a turn', async language => {
  const s = setup(language); const original = s.fetcher.getMockImplementation()!;
  s.fetcher.mockImplementation((url, init) => url === '/api/chat' ? Promise.resolve(Response.json({ greeting })) : original(url, init));
  await greet(s); const text = language === 'hi-IN' ? greeting.hindi : greeting.english;
  expect(s.socket.sent.at(-1)).toEqual({ realtimeInput: { text: '[GENIE REPLY] ' + text } });
  expect(s.state().state).toBe('speaking'); expect(s.send).not.toHaveBeenCalled();
  s.content({ outputTranscription: { text }, ...sound, turnComplete: true }); await flush();
  expect(s.audio.play).toHaveBeenCalledOnce(); s.drain.resolve(); await flush();
  expect(s.state().state).toBe('listening'); expect(s.state().message).toBe('');
  expect(s.fetcher.mock.calls.some(([url]) => url === '/api/voice/reply')).toBe(false);
  await flush(44_999); expect(s.status().live).toBe(true); s.live.end();
});
it.each(['tap', 'interrupted', 'transcript', 'typed', 'tapped'])('lets %s win during the greeting and answers the user once', async action => {
  const s = setup(); await greet(s);
  expect(s.state().state).toBe('speaking');
  if (action === 'tap') s.live.tap();
  if (action === 'interrupted') { s.content({ interrupted: true }); await flush(); }
  if (action === 'typed' || action === 'tapped') s.live.turn(action === 'typed' ? { text: 'dosa', via: 'typed' } : { choose_dish_id: 'dosa', via: 'typed' });
  else { s.content({ inputTranscription: { text: 'dosa' } }); await flush(); expect(s.state().state).toBe('listening'); s.content({ turnComplete: true }); }
  await flush(); expect(s.send).toHaveBeenCalledOnce(); expect(s.state().heard).toBe(action === 'typed' || action === 'tapped' ? '' : 'dosa');
  expect(s.socket.sent.at(-1)).toEqual({ realtimeInput: { text: '[GENIE REPLY] Dosa costs ₹150.' } }); s.live.end();
});
it.each(['timeout', 'violation'])('silently listens after greeting %s', async reason => {
  const s = setup(); await greet(s);
  if (reason === 'timeout') await flush(8000);
  else { s.content({ outputTranscription: { text: 'Your total is ₹999.' }, ...sound }); await flush(); }
  expect(s.state().state).toBe('listening'); expect(s.state().message).toBe(''); expect(s.send).not.toHaveBeenCalled();
  s.content(sound); await flush(); expect(s.audio.play).not.toHaveBeenCalled();
  await ask(s); expect(s.send).toHaveBeenCalledOnce(); s.live.end();
});
it('skips the greeting with a bill awaiting confirmation', async () => {
  const s = setup(); s.bill.mockReturnValue('bill'); await greet(s);
  expect(s.socket.sent).toEqual([{ setup: { model: 'models/live' } }]); expect(s.state().state).toBe('listening'); s.live.end();
});
it('still skips the greeting if the bill present at start disappears during setup', async () => {
  const s = setup(); s.bill.mockReturnValue('bill'); s.live.start(); await flush();
  s.bill.mockReturnValue(undefined); s.socket.onopen?.(); s.socket.receive({ setupComplete: {} }); await flush();
  expect(s.socket.sent).toEqual([{ setup: { model: 'models/live' } }]); s.live.end();
});
it('fetches the greeting beside the token, uses fallback when slow, and ignores its late result', async () => {
  const s = setup('hi-IN'); const pending = deferred<Response>(); const original = s.fetcher.getMockImplementation()!;
  s.fetcher.mockImplementation((url, init) => url === '/api/chat' ? pending.promise : original(url, init));
  await greet(s);
  expect(s.fetcher).toHaveBeenCalledWith('/api/chat', expect.objectContaining({ signal: expect.any(AbortSignal) }));
  expect(s.socket.sent.at(-1)).toEqual({ realtimeInput: { text: '[GENIE REPLY] नमस्ते, मैं जिनी हूँ, Twiggy की AI फ़ूड असिस्टेंट। आज मैं आपकी क्या मदद कर सकती हूँ?' } });
  pending.resolve(Response.json({ greeting })); await flush(); expect(s.socket.sent).toHaveLength(2); s.live.end();
});
it('does not mistake a model tool call prompted by the introduction for a user turn', async () => {
  const s = setup(); await greet(s);
  s.call("Hi, I'm Genie, Twiggy's AI food assistant. How can I help you today?"); await flush();
  expect(s.send).not.toHaveBeenCalled(); expect(s.fetcher.mock.calls.some(([url]) => url === '/api/voice/reply')).toBe(false);
  await ask(s, 'dosa', 'user'); expect(s.send).toHaveBeenCalledOnce(); s.live.end();
});
it('preserves words spoken during setup and answers them without playing the introduction', async () => {
  const s = setup(); s.live.start(); await flush(); s.socket.onopen?.();
  s.mic(.2, 'first'); s.mic(.05, 'noise'); s.mic(.2, 'second'); s.mic(.2, 'third');
  expect(s.socket.sent).toEqual([{ setup: { model: 'models/live' } }]);
  s.socket.receive({ setupComplete: {} }); await flush();
  expect(s.socket.sent.slice(1)).toEqual(['first', 'noise', 'second', 'third'].map(data => ({ realtimeInput: { audio: { data, mimeType: 'audio/pcm;rate=16000' } } })));
  s.content({ inputTranscription: { text: 'dosa please' }, turnComplete: true }); await flush();
  expect(s.send).toHaveBeenCalledExactlyOnceWith({ text: 'dosa please', via: 'voice' }, expect.any(AbortSignal));
  expect(s.socket.sent.filter(value => JSON.stringify(value).includes("Hi, I'm Genie"))).toHaveLength(0); s.live.end();
});
it('speaks the greeting after room noise throughout the connection without sending buffered audio', async () => {
  const s = setup(); s.live.start(); await flush(); s.socket.onopen?.();
  for (let i = 0; i < 59; i++) { s.mic(.05, 'noise'); await flush(100); }
  s.socket.receive({ setupComplete: {} }); await flush();
  const text = "Hi, I'm Genie, Twiggy's AI food assistant. How can I help you today?";
  expect(s.socket.sent.slice(1)).toEqual([{ realtimeInput: { text: '[GENIE REPLY] ' + text } }]);
  s.content({ outputTranscription: { text }, ...sound, turnComplete: true }); await flush();
  expect(s.audio.play).toHaveBeenCalledExactlyOnceWith('AQI=');
  expect(s.send).not.toHaveBeenCalled(); s.live.end();
});
it.each([1, 2])('speaks the greeting after only %s loud microphone frames', async count => {
  const s = setup(); s.live.start(); await flush(); s.socket.onopen?.();
  for (let i = 0; i < count; i++) s.mic(.2, 'click');
  s.socket.receive({ setupComplete: {} }); await flush();
  expect(s.socket.sent.slice(1)).toEqual([{ realtimeInput: { text: "[GENIE REPLY] Hi, I'm Genie, Twiggy's AI food assistant. How can I help you today?" } }]);
  expect(s.state().state).toBe('speaking'); s.live.end();
});
it('does not count microphone frames at the speech threshold as speech during setup', async () => {
  const s = setup(); s.live.start(); await flush(); s.socket.onopen?.();
  for (let i = 0; i < 3; i++) s.mic(.1);
  s.socket.receive({ setupComplete: {} }); await flush();
  expect(s.state().state).toBe('speaking');
  expect(s.socket.sent).toHaveLength(2); s.live.end();
});
it('ignores a tool call during the greeting after connecting room noise', async () => {
  const s = setup(); s.live.start(); await flush(); s.socket.onopen?.();
  s.mic(.05, 'noise'); s.socket.receive({ setupComplete: {} }); await flush();
  s.call("Hi, I'm Genie, Twiggy's AI food assistant. How can I help you today?"); await flush();
  expect(s.send).not.toHaveBeenCalled();
  expect(s.socket.sent.at(-1)).toEqual({ toolResponse: { functionResponses: [{ id: 'c1', name: 'ask_genie', response: { reply: '' } }] } });
  s.live.end();
});
it.each(['interrupted', 'transcript'])('answers speech during the greeting after noise via %s', async action => {
  const s = setup(); s.live.start(); await flush(); s.socket.onopen?.();
  s.mic(.05, 'noise'); s.socket.receive({ setupComplete: {} }); await flush();
  expect(s.state().state).toBe('speaking');
  s.mic(.2, 'user');
  if (action === 'interrupted') { s.content({ interrupted: true }); await flush(); }
  s.content({ inputTranscription: { text: 'dosa please' }, turnComplete: true }); await flush();
  expect(s.send).toHaveBeenCalledExactlyOnceWith({ text: 'dosa please', via: 'voice' }, expect.any(AbortSignal));
  expect(s.socket.sent.at(-1)).toEqual({ realtimeInput: { text: '[GENIE REPLY] Dosa costs ₹150.' } }); s.live.end();
});
it('keeps only the newest six seconds of opening audio in order', async () => {
  const s = setup(); s.live.start(); await flush(); s.socket.onopen?.();
  for (let i = 0; i < 63; i++) s.mic(i < 3 ? .2 : .05, 'frame-' + i);
  s.socket.receive({ setupComplete: {} }); await flush();
  expect(s.socket.sent.slice(1)).toEqual(Array.from({ length: 60 }, (_, i) => ({ realtimeInput: { audio: { data: 'frame-' + (i + 3), mimeType: 'audio/pcm;rate=16000' } } })));
  expect(s.state().state).toBe('listening'); s.live.end();
});
it('resets connecting speech detection and buffered audio at each voice start', async () => {
  const s = setup(); s.live.start(); await flush(); s.socket.onopen?.();
  s.mic(); s.mic(); s.mic(); s.live.end();
  const before = s.socket.sent.length;
  s.live.start(); await flush(); s.socket.onopen?.();
  s.mic(.05, 'noise'); s.socket.receive({ setupComplete: {} }); await flush();
  expect(s.socket.sent.slice(before)).toEqual([
    { setup: { model: 'models/live' } },
    { realtimeInput: { text: "[GENIE REPLY] Hi, I'm Genie, Twiggy's AI food assistant. How can I help you today?" } },
  ]);
  expect(s.state().state).toBe('speaking'); s.live.end();
});
it('silently resumes listening if the greeting stalls after partial output', async () => {
  const s = setup(); await greet(s);
  s.content({ outputTranscription: { text: 'Hi, I' }, ...sound }); await flush(8000);
  expect(s.state().state).toBe('listening'); expect(s.state().message).toBe(''); expect(s.send).not.toHaveBeenCalled();
  await ask(s); expect(s.send).toHaveBeenCalledOnce(); s.live.end();
});
