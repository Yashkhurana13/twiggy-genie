// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createVoicePlayer } from '@/lib/voice-player';
class Source {
  buffer: AudioBuffer | null = null; onended: (() => void) | null = null;
  connect = vi.fn(); disconnect = vi.fn(); stop = vi.fn();
  start = vi.fn((at: number) => { setTimeout(() => this.onended?.(), Math.ceil((at + this.buffer!.duration - Context.latest.currentTime) * 1000)); });
}
class Context {
  static latest: Context; static count = 0;
  state = 'suspended'; destination = {}; sources: Source[] = [];
  get currentTime() { return Date.now() / 1000; }
  constructor() { Context.latest = this; Context.count++; }
  resume = vi.fn(async () => { this.state = 'running'; });
  createBuffer(channels: number, length: number, rate: number) { const samples = new Float32Array(length); return { duration: length / rate, numberOfChannels: channels, sampleRate: rate, getChannelData: () => samples, copyToChannel: (value: Float32Array) => samples.set(value) } as unknown as AudioBuffer; }
  createBufferSource() { const source = new Source(); this.sources.push(source); return source; }
}
class Utterance { lang = ''; voice: unknown; onend: (() => void) | null = null; onerror: (() => void) | null = null; constructor(public text: string) {} }
let controller: ReadableStreamDefaultController<Uint8Array>;
let requestSignal: AbortSignal | null | undefined;
function stream() { return new Response(new ReadableStream<Uint8Array>({ start(value) { controller = value; } }), { headers: { 'Content-Type': 'audio/l16; rate=24000; channels=1' } }); }
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(0); Context.count = 0;
  vi.stubGlobal('AudioContext', Context); vi.stubGlobal('SpeechSynthesisUtterance', Utterance);
  vi.stubGlobal('fetch', vi.fn(async (_url, init) => { requestSignal = init.signal; return stream(); }));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
async function tick(ms = 0) { await vi.advanceTimersByTimeAsync(ms); }
it('unlocks synchronously in the tap and reuses one context for multiple replies', async () => {
  const player = createVoicePlayer(); player.unlock(); expect(Context.count).toBe(1); expect(Context.latest.resume).toHaveBeenCalledOnce();
  vi.mocked(fetch).mockResolvedValue(new Response(null, { status: 204 })); await player.play(); await player.play(); expect(Context.count).toBe(1);
  expect(fetch).toHaveBeenCalledWith('/api/voice/speak', expect.objectContaining({ method: 'POST', signal: expect.any(AbortSignal) }));
  expect(vi.mocked(fetch).mock.calls[0][1]?.body).toBeUndefined();
});
it('buffers the start, decodes an odd byte split as little endian, and resolves only after sound ends', async () => {
  const player = createVoicePlayer(); player.unlock(); let finished = false;
  const result = player.play().then(() => { finished = true; }); await tick();
  controller.enqueue(new Uint8Array([0])); await tick(); expect(Context.latest.sources).toHaveLength(0);
  controller.enqueue(new Uint8Array([128, 255, 127, 0, 0])); await tick(); expect(Context.latest.sources).toHaveLength(0);
  controller.close(); await tick();
  const samples = Context.latest.sources[0].buffer!.getChannelData(0);
  expect([...samples]).toEqual([-1, 32767 / 32768, 0]); expect(finished).toBe(false);
  await tick(100); await result; expect(finished).toBe(true);
});
it('schedules on-time chunks without gaps and starts late chunks from the current clock', async () => {
  const player = createVoicePlayer(); player.unlock(); const result = player.play(); await tick();
  controller.enqueue(new Uint8Array(4800)); await tick(); const first = Context.latest.sources[0]; expect(first).toBeTruthy();
  controller.enqueue(new Uint8Array(4800)); await tick(); const second = Context.latest.sources[1];
  expect(second.start.mock.calls[0][0]).toBeCloseTo(first.start.mock.calls[0][0] + .1);
  await tick(500); controller.enqueue(new Uint8Array(4800)); await tick(); const third = Context.latest.sources[2];
  expect(third.start.mock.calls[0][0]).toBeGreaterThanOrEqual(.5); controller.close(); await tick(200); await result;
});
it('flushes a small starting buffer even when the network has not finished', async () => {
  const player = createVoicePlayer(); player.unlock(); const result = player.play(); await tick(); controller.enqueue(new Uint8Array(48)); await tick(100);
  expect(Context.latest.sources).toHaveLength(1); controller.close(); await tick(100); await result;
});
it('stops and aborts during the first chunk; late bytes never play', async () => {
  const player = createVoicePlayer(); player.unlock(); const result = player.play().catch(e => e); await tick();
  controller.enqueue(new Uint8Array(4800)); await tick(); player.stop(); expect(requestSignal?.aborted).toBe(true);
  expect(Context.latest.sources[0].stop).toHaveBeenCalledOnce(); expect((await result).name).toBe('AbortError');
  await tick(1000); expect(Context.latest.sources).toHaveLength(1);
});
it('stops while waiting for the first response and ignores a late response', async () => {
  let resolve!: (r: Response) => void; vi.mocked(fetch).mockReturnValue(new Promise(r => { resolve = r; }));
  const player = createVoicePlayer(); player.unlock(); const result = player.play().catch(e => e); player.stop();
  expect((await result).name).toBe('AbortError'); resolve(stream()); await tick(); expect(Context.latest.sources).toHaveLength(0);
});
it('reads the JSON fallback in its language and waits for utterance completion', async () => {
  let utterance!: Utterance; const hindi = { lang: 'hi-IN', name: 'Hindi' };
  const synthesis = { getVoices: () => [{ lang: 'en-IN' }, hindi], speak: vi.fn((value: Utterance) => { utterance = value; }), cancel: vi.fn() };
  vi.stubGlobal('speechSynthesis', synthesis); vi.mocked(fetch).mockResolvedValue(Response.json({ text: 'Namaste', language: 'hi-IN' }));
  const player = createVoicePlayer(); let finished = false; const result = player.play().then(() => { finished = true; }); await tick();
  expect(utterance.text).toBe('Namaste'); expect(utterance.lang).toBe('hi-IN'); expect(utterance.voice).toBe(hindi); expect(finished).toBe(false);
  utterance.onend?.(); await result; expect(finished).toBe(true);
});
it('stops browser speech immediately', async () => {
  const synthesis = { getVoices: () => [], speak: vi.fn(), cancel: vi.fn() }; vi.stubGlobal('speechSynthesis', synthesis);
  vi.mocked(fetch).mockResolvedValue(Response.json({ text: 'Hello', language: 'en-IN' }));
  const player = createVoicePlayer(); const result = player.play().catch(e => e); await tick(); player.stop(); expect(synthesis.cancel).toHaveBeenCalledOnce(); expect((await result).name).toBe('AbortError');
});
it('handles 204 and JSON without speech synthesis as silence', async () => {
  const player = createVoicePlayer(); vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 204 })).mockResolvedValueOnce(Response.json({ text: 'hello', language: 'en-IN' }));
  await player.play(); await player.play(); expect(Context.count).toBe(0);
});
it.each(['suspended', 'interrupted'])('resumes a context which became %s before playback', async state => {
  const player = createVoicePlayer(); player.unlock(); await tick();
  const context = Context.latest; context.state = state; context.resume.mockClear();
  const result = player.play(); await tick();
  expect(context.resume).toHaveBeenCalledOnce(); expect(context.state).toBe('running');
  controller.enqueue(new Uint8Array(4800)); controller.close(); await tick(200); await result;
  expect(context.sources).toHaveLength(1); expect(Context.count).toBe(1);
});
it.each(['suspended', 'interrupted'])('rejects playback promptly if a %s context stays paused', async state => {
  const player = createVoicePlayer(); player.unlock(); await tick();
  Context.latest.state = state; Context.latest.resume.mockImplementation(async () => {});
  let settled = false;
  const result = player.play().catch(error => error); void result.then(() => { settled = true; });
  await tick(1100);
  expect(settled).toBe(true); expect((await result).message).toMatch(/sound.*paused|enable sound/i);
  expect(Context.latest.sources).toHaveLength(0);
});
