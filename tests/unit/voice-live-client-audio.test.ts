import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createLiveVoiceAudio } from '@/lib/voice-live-audio';
import { createLiveVoice, type LiveSocket } from '@/lib/voice-live';
import type { VoiceSnapshot, VoiceTurnResult } from '@/lib/voice-loop';

class Node {
  connect = vi.fn(); disconnect = vi.fn();
}
class Worklet extends Node {
  static latest: Worklet;
  port = { onmessage: null as ((event: { data: { pcm: ArrayBuffer; level: number } }) => void) | null, close: vi.fn() };
  onprocessorerror: (() => void) | null = null;
  constructor(...args: unknown[]) { super(); Worklet.latest = this; argumentsUsed = args; }
}
let argumentsUsed: unknown[];
function setup() {
  const track = { stop: vi.fn(), enabled: true };
  const stream = { getTracks: () => [track] };
  const source = new Node();
  const sources: (Node & { buffer: { duration: number } | null; start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn>; onended: (() => void) | null })[] = [];
  const buffers: Float32Array[] = [];
  const context = {
    currentTime: 5, destination: {}, audioWorklet: { addModule: vi.fn(async () => {}) },
    createMediaStreamSource: vi.fn(() => source),
    createGain: () => Object.assign(new Node(), { gain: { value: 1 } }),
    createBuffer: vi.fn((_channels: number, length: number, rate: number) => {
      const data = new Float32Array(length); buffers.push(data);
      return { duration: length / rate, getChannelData: () => data };
    }),
    createBufferSource: () => {
      const node = Object.assign(new Node(), { buffer: null, start: vi.fn(), stop: vi.fn(), onended: null }); sources.push(node); return node;
    },
  };
  const getUserMedia = vi.fn(async () => stream);
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
  vi.stubGlobal('AudioWorkletNode', Worklet);
  const shared = { unlock: vi.fn(), running: vi.fn(async () => context as unknown as AudioContext) };
  const fetcher = vi.fn<typeof fetch>(async () => new Response(null, { status: 404 }));
  const audio = createLiveVoiceAudio(shared, fetcher);
  const callbacks = { onAudio: vi.fn(), onError: vi.fn() };
  return { audio, callbacks, context, source, sources, buffers, track, stream, getUserMedia, shared, fetcher };
}
beforeEach(() => vi.useFakeTimers());
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it.each([16000, 44100, 48000])('resamples %s Hz worklet input into 100 ms little-endian mono PCM chunks without drift', rate => {
  const chunks: { pcm: ArrayBuffer; level: number }[] = [];
  let Processor!: new () => { process(inputs: Float32Array[][]): boolean };
  vm.runInNewContext(readFileSync('public/voice-mic.js', 'utf8'), {
    sampleRate: rate,
    AudioWorkletProcessor: class { port = { postMessage: (value: { pcm: ArrayBuffer; level: number }) => chunks.push(value) }; },
    registerProcessor: (_name: string, value: typeof Processor) => { Processor = value; },
  });
  const processor = new Processor();
  for (let i = 0; i < rate; i += 128) {
    const length = Math.min(128, rate - i);
    expect(processor.process([[new Float32Array(length).fill(.75), new Float32Array(length).fill(-.25)]])).toBe(true);
  }
  expect(chunks).toHaveLength(10);
  for (const chunk of chunks) {
    expect(chunk.pcm.byteLength).toBe(3200); expect(chunk.level).toBeGreaterThan(0);
    const view = new DataView(chunk.pcm); expect(view.getInt16(0, true)).toBe(8192); expect(view.getInt16(3198, true)).toBe(8192);
  }
});
it('opens a processed mono mic, runs the public worklet and emits base64 PCM with levels', async () => {
  const s = setup(); await s.audio.start(s.callbacks);
  expect(s.getUserMedia).toHaveBeenCalledWith({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
  expect(s.context.audioWorklet.addModule).toHaveBeenCalledWith('/voice-mic.js');
  expect(argumentsUsed[1]).toBe('voice-mic');
  Worklet.latest.port.onmessage?.({ data: { pcm: new Uint8Array([0, 128, 255, 127]).buffer, level: .4 } });
  expect(s.callbacks.onAudio).toHaveBeenCalledWith('AID/fw==', .4);
  s.audio.mute(true); expect(s.track.enabled).toBe(false); s.audio.mute(false); expect(s.track.enabled).toBe(true);
  s.audio.stop(); expect(s.track.stop).toHaveBeenCalledOnce(); expect(s.source.disconnect).toHaveBeenCalled(); expect(Worklet.latest.port.onmessage).toBeNull();
});
it('schedules 24 kHz PCM back to back and reports drained only after every source ends', async () => {
  const s = setup(); await s.audio.start(s.callbacks);
  const data = btoa(String.fromCharCode(...new Uint8Array(4800)));
  s.audio.play(data); s.audio.play(data);
  expect(s.context.createBuffer).toHaveBeenCalledWith(1, 2400, 24000);
  expect(s.sources[0].start.mock.calls[0][0]).toBeCloseTo(5.35);
  expect(s.sources[1].start.mock.calls[0][0]).toBeCloseTo(5.45);
  const drained = vi.fn(); void s.audio.drained().then(drained); await Promise.resolve(); expect(drained).not.toHaveBeenCalled();
  s.sources[0].onended?.(); await Promise.resolve(); expect(drained).not.toHaveBeenCalled();
  s.sources[1].onended?.(); await Promise.resolve(); expect(drained).toHaveBeenCalledOnce(); s.audio.stop();
});
it('rebuilds a 300 ms cushion after underrun, keeping the next buffers contiguous', async () => {
  const s = setup(); await s.audio.start(s.callbacks);
  const data = btoa(String.fromCharCode(...new Uint8Array(4800)));
  s.audio.play(data); s.context.currentTime = 7;
  s.audio.play(data); s.audio.play(data);
  expect(s.sources[1].start.mock.calls[0][0]).toBeCloseTo(7.3);
  expect(s.sources[2].start.mock.calls[0][0]).toBeCloseTo(7.4);
  s.audio.clear(); s.audio.play(data);
  expect(s.sources[3].start.mock.calls[0][0]).toBeCloseTo(7.35); s.audio.stop();
});
it('clears all queued playback at once, resolves drain and prevents late worklet events after stop', async () => {
  const s = setup(); await s.audio.start(s.callbacks); s.audio.play('AID/fw==');
  const drained = vi.fn(); void s.audio.drained().then(drained); s.audio.clear(); await Promise.resolve();
  expect(s.sources[0].stop).toHaveBeenCalledOnce(); expect(s.sources[0].disconnect).toHaveBeenCalled(); expect(drained).toHaveBeenCalledOnce();
  const late = Worklet.latest.port.onmessage; s.audio.stop(); late?.({ data: { pcm: new ArrayBuffer(2), level: 1 } }); expect(s.callbacks.onAudio).not.toHaveBeenCalled();
});
it('stops permission granted after End and cleans tracks when loading the worklet fails', async () => {
  const s = setup(); let resolve!: (stream: typeof s.stream) => void;
  s.getUserMedia.mockReturnValue(new Promise(r => { resolve = r; }));
  const opening = s.audio.start(s.callbacks); s.audio.stop(); resolve(s.stream); await opening;
  expect(s.track.stop).toHaveBeenCalledOnce(); expect(s.context.createMediaStreamSource).not.toHaveBeenCalled();
  const t = setup(); t.context.audioWorklet.addModule.mockRejectedValue(new Error('unsupported'));
  await expect(t.audio.start(t.callbacks)).rejects.toThrow('unsupported'); expect(t.track.stop).toHaveBeenCalledOnce();
});
function wav() {
  const bytes = new Uint8Array(48); const view = new DataView(bytes.buffer);
  for (const [at, value] of [[0, 'RIFF'], [8, 'WAVE'], [12, 'fmt '], [36, 'data']] as const) bytes.set(new TextEncoder().encode(value), at);
  view.setUint32(4, 40, true); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true); view.setUint32(24, 24000, true);
  view.setUint32(28, 48000, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true); view.setUint32(40, 4, true); view.setInt16(44, -32768, true); view.setInt16(46, 32767, true);
  return bytes;
}
it('plays the requested 44-byte-header waiting WAV, stops it when real PCM begins, and ignores missing or broken cues', async () => {
  const s = setup(); await s.audio.start(s.callbacks); s.fetcher.mockResolvedValueOnce(new Response(wav()));
  await s.audio.wait('hi-IN'); expect(s.fetcher).toHaveBeenCalledWith('/voice/wait-hi.wav', expect.objectContaining({ signal: expect.any(AbortSignal) }));
  expect(s.buffers[0][0]).toBe(-1); expect(s.buffers[0][1]).toBeCloseTo(1);
  s.audio.play('AAA='); expect(s.sources[0].stop).toHaveBeenCalledOnce();
  await s.audio.wait('en-IN'); s.fetcher.mockResolvedValueOnce(new Response(new Uint8Array([1, 2, 3]))); await s.audio.wait('en-IN');
  expect(s.sources).toHaveLength(2); s.audio.stop();
});
it('ignores a cue fetch that finishes after stopWait', async () => {
  const s = setup(); await s.audio.start(s.callbacks); let resolve!: (value: Response) => void;
  s.fetcher.mockReturnValue(new Promise(r => { resolve = r; })); const waiting = s.audio.wait('en-IN'); s.audio.stopWait(); resolve(new Response(wav())); await waiting;
  expect(s.sources).toHaveLength(0); s.audio.stop();
});
it('does not resurrect playback when the shared context resumes after stop', async () => {
  const s = setup(); let resolve!: (value: AudioContext) => void;
  s.shared.running.mockReturnValue(new Promise(r => { resolve = r; }));
  const opening = s.audio.start(s.callbacks); await Promise.resolve(); s.audio.stop(); resolve(s.context as unknown as AudioContext); await opening;
  s.audio.play('AAA='); expect(s.sources).toHaveLength(0); expect(s.track.stop).toHaveBeenCalledOnce();
});

it('keeps frames contiguous when the next checked batch arrives just before queued playback ends', async () => {
  const s = setup(); await s.audio.start(s.callbacks);
  const data = btoa(String.fromCharCode(...new Uint8Array(48000)));
  s.audio.play(data); s.context.currentTime = 6.035; s.audio.play(data);
  expect(s.sources[0].start.mock.calls[0][0]).toBeCloseTo(5.35);
  expect(s.sources[1].start.mock.calls[0][0]).toBeCloseTo(6.35, 6);
  s.context.currentTime = 7.035; s.audio.play(data);
  expect(s.sources[2].start.mock.calls[0][0]).toBeCloseTo(7.35, 6); s.audio.stop();
});

it.each([
  ['Your dosa is ready. Total ₹138. Please check the cart.', ['Your dosa ', 'is ready. ', 'Total one hundred thirty eight rupees. ', 'Please check the cart.']],
  ['Add kar diya. Total 138 rupaye. Cart mein hai.', ['Add ', 'kar diya. ', 'Total one hundred thirty eight rupaye. ', 'Cart mein hai.']],
  ['कार्ट में जोड़ दिया। कुल 92 रुपये। नीचे देखें।', ['कार्ट में ', 'जोड़ दिया। ', 'कुल बानवे रुपये। ', 'नीचे देखें।']],
])('plays the measured Live stream without gaps through the real PCM scheduler: %s', async (reply, pieces) => {
  const s = setup();
  const socket: LiveSocket = { onopen: null, onmessage: null, onerror: null, onclose: null, send: vi.fn(), close: vi.fn() };
  let resolve!: (value: VoiceTurnResult) => void;
  const turn = new Promise<VoiceTurnResult>(r => { resolve = r; });
  let snapshot!: VoiceSnapshot;
  const live = createLiveVoice({ audio: s.audio, connect: () => socket, send: () => turn, bill: () => undefined, language: () => 'en-IN',
    fetch: async path => Response.json(path.toString().includes('/reply') ? { text: reply } : { token: 't', model: 'm', url: 'wss://live.example' }),
    timers: { setTimeout, clearTimeout }, onChange: value => { snapshot = value; }, onStatus: () => {}, onSignIn: () => {}, onFallback: () => {},
  });
  async function receive(value: object) {
    socket.onmessage?.(new MessageEvent('message', { data: JSON.stringify(value) }));
    await vi.advanceTimersByTimeAsync(0);
  }
  live.start(); await vi.advanceTimersByTimeAsync(0); socket.onopen?.(new Event('open'));
  await receive({ setupComplete: {} });
  await receive({ serverContent: { inputTranscription: { text: 'find dosa' } } });
  await receive({ toolCall: { functionCalls: [{ id: 'c1', name: 'ask_genie', args: { text: 'find dosa' } }] } });
  await vi.advanceTimersByTimeAsync(1); await receive({ serverContent: { turnComplete: true } });
  expect(snapshot.state).toBe('thinking');
  resolve({ done: true, orderPlaced: true }); await vi.advanceTimersByTimeAsync(0);
  const data = btoa(String.fromCharCode(...new Uint8Array(48000)));
  for (let i = 0; i < pieces.length; i++) {
    s.context.currentTime = i === 3 ? 8.035 : 5 + i;
    await receive({ serverContent: { outputTranscription: { text: pieces[i] } } });
    if (i < pieces.length - 1) await receive({ serverContent: { modelTurn: { parts: [{ inlineData: { data } }] } } });
    expect(s.sources).toHaveLength(Math.min(i + 1, 3));
    await vi.advanceTimersByTimeAsync(1000);
  }
  expect(s.sources).toHaveLength(3);
  expect(s.sources.map(node => node.start.mock.calls[0][0])).toEqual([5.35, 6.35, 7.35]);
  expect(snapshot.message).toBe(''); expect(socket.close).not.toHaveBeenCalled();
  await receive({ serverContent: { turnComplete: true } });
  s.sources[0].onended?.(); s.sources[1].onended?.(); await vi.advanceTimersByTimeAsync(0);
  expect(socket.close).not.toHaveBeenCalled();
  s.sources[2].onended?.(); await vi.advanceTimersByTimeAsync(0);
  expect(snapshot.state).toBe('idle'); expect(snapshot.message).toBe(''); expect(socket.close).toHaveBeenCalledOnce();
});

it('adds 300 ms after an underrun, joins queued frames, and resets the 350 ms head start on clear', async () => {
  const s = setup(); await s.audio.start(s.callbacks);
  const data = btoa(String.fromCharCode(...new Uint8Array(4800)));
  s.audio.play(data); expect(s.sources[0].start.mock.calls[0][0]).toBeCloseTo(5.35);
  s.context.currentTime = 6; s.sources[0].onended?.(); s.audio.play(data); s.audio.play(data);
  expect(s.sources[1].start.mock.calls[0][0]).toBeCloseTo(6.3);
  expect(s.sources[2].start.mock.calls[0][0]).toBeCloseTo(6.4);
  s.audio.clear(); s.audio.play(data);
  expect(s.sources[3].start.mock.calls[0][0]).toBeCloseTo(6.35); s.audio.stop();
});
it('keeps the waiting cue immediate and reserves the head start for the reply', async () => {
  const s = setup(); await s.audio.start(s.callbacks); s.fetcher.mockResolvedValueOnce(new Response(wav()));
  await s.audio.wait('en-IN'); expect(s.sources[0].start.mock.calls[0][0]).toBe(5);
  s.audio.play('AAA='); expect(s.sources[1].start.mock.calls[0][0]).toBeCloseTo(5.35); s.audio.stop();
});
