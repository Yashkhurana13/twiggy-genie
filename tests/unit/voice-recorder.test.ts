// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createVoiceAudio, createVoiceRecorder } from '@/lib/voice-recorder';
import { createVoicePlayer } from '@/lib/voice-player';

let amplitude: number;
const track = { stop: vi.fn() };
const source = { connect: vi.fn(), disconnect: vi.fn() };
const analyser = { fftSize: 0, connect: vi.fn(), disconnect: vi.fn(), getFloatTimeDomainData: (samples: Float32Array) => samples.fill(amplitude) };
class Context {
  static instances: Context[] = [];
  state = 'running';
  destination = {};
  resume = vi.fn(async () => { this.state = 'running'; });
  close = vi.fn(async () => { this.state = 'closed'; });
  createMediaStreamSource() { return source; }
  createAnalyser() { return analyser; }
  constructor() { Context.instances.push(this); }
}
class Recorder {
  static latest: Recorder;
  static isTypeSupported = vi.fn((type: string) => type.startsWith('audio/webm'));
  state = 'inactive'; mimeType: string;
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(_stream: unknown, public options: { mimeType: string; audioBitsPerSecond?: number }) { this.mimeType = options.mimeType; Recorder.latest = this; }
  start() { this.state = 'recording'; }
  stop() { this.state = 'inactive'; this.ondataavailable?.({ data: new Blob(['audio'], { type: this.mimeType }) }); this.onstop?.(); }
}
beforeEach(() => {
  vi.useFakeTimers(); amplitude = 0.01; vi.clearAllMocks(); Context.instances = [];
  vi.stubGlobal('MediaRecorder', Recorder);
  vi.stubGlobal('AudioContext', Context);
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: vi.fn(async () => ({ getTracks: () => [track] })) } });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
async function calibrated() { await vi.advanceTimersByTimeAsync(350); }
it('calibrates noise, rejects a short click, then records a sentence until 1.1 seconds of quiet', async () => {
  const recorder = createVoiceRecorder(); const level = vi.fn();
  const result = recorder.record({ onLevel: level }); await calibrated();
  amplitude = .2; await vi.advanceTimersByTimeAsync(100); amplitude = .01;
  await vi.advanceTimersByTimeAsync(1200);
  expect(track.stop).not.toHaveBeenCalled();
  amplitude = .2; await vi.advanceTimersByTimeAsync(200); amplitude = .01;
  await vi.advanceTimersByTimeAsync(1050); expect(track.stop).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(100);
  expect((await result).kind).toBe('audio');
  expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledWith({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
  expect(level.mock.calls.some(([n]) => n > 0 && n <= 1)).toBe(true);
  expect(track.stop).toHaveBeenCalledOnce(); expect(source.disconnect).toHaveBeenCalled(); expect(analyser.disconnect).toHaveBeenCalled(); expect(Context.instances[0].close).not.toHaveBeenCalled();
  expect(source.connect).toHaveBeenCalledWith(analyser);
  expect(source.connect).not.toHaveBeenCalledWith(Context.instances[0].destination);
  expect(analyser.connect).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});
it('returns no speech after 8 seconds of room noise and frees every resource', async () => {
  const result = createVoiceRecorder().record({}); await vi.advanceTimersByTimeAsync(8000);
  expect(await result).toEqual({ kind: 'no-speech' }); expect(track.stop).toHaveBeenCalledOnce(); expect(Context.instances[0].close).not.toHaveBeenCalled(); expect(vi.getTimerCount()).toBe(0);
});
it.each([.2, .018])('hears speech at level %s from the first sample, before 300 ms', async level => {
  amplitude = level;
  const result = createVoiceRecorder().record({});
  await vi.advanceTimersByTimeAsync(225); amplitude = .001;
  await vi.advanceTimersByTimeAsync(1200);
  expect(track.stop).toHaveBeenCalledOnce();
  expect((await result).kind).toBe('audio');
});
it.each([.04, .2, .9])('rejects a constant loud hum at level %s', async level => {
  amplitude = level;
  const result = createVoiceRecorder().record({});
  await vi.advanceTimersByTimeAsync(8000);
  expect(await result).toEqual({ kind: 'no-speech' });
  expect(vi.getTimerCount()).toBe(0);
});
it('rejects a steady hum which starts midway through listening', async () => {
  const result = createVoiceRecorder().record({});
  await vi.advanceTimersByTimeAsync(2000); amplitude = .4;
  await vi.advanceTimersByTimeAsync(6000);
  expect(track.stop).toHaveBeenCalledOnce();
  expect(await result).toEqual({ kind: 'no-speech' });
});
it('ends a sentence when only a loud steady fan remains', async () => {
  amplitude = .2;
  const result = createVoiceRecorder().record({}); await vi.advanceTimersByTimeAsync(2000);
  for (const level of [.5, .3, .5, .3]) { amplitude = level; await vi.advanceTimersByTimeAsync(100); }
  amplitude = .2; await vi.advanceTimersByTimeAsync(1400);
  expect(track.stop).toHaveBeenCalledOnce(); expect((await result).kind).toBe('audio');
});
it('hears quiet speech after a quiet room without an initial calibration gap', async () => {
  amplitude = .002;
  const result = createVoiceRecorder().record({}); await vi.advanceTimersByTimeAsync(2000);
  amplitude = .018; await vi.advanceTimersByTimeAsync(225); amplitude = .002;
  await vi.advanceTimersByTimeAsync(1200);
  expect(track.stop).toHaveBeenCalledOnce(); expect((await result).kind).toBe('audio');
});
it('rejects a short click from the first sample', async () => {
  amplitude = .8;
  const result = createVoiceRecorder().record({});
  await vi.advanceTimersByTimeAsync(75); amplitude = .001;
  await vi.advanceTimersByTimeAsync(7925);
  expect(await result).toEqual({ kind: 'no-speech' });
});
it('returns recorded audio on manual finish even when the detector heard nothing', async () => {
  const recorder = createVoiceRecorder(); const result = recorder.record({});
  await vi.advanceTimersByTimeAsync(100); recorder.finish();
  const value = await result;
  expect(value.kind).toBe('audio');
  expect(value.kind === 'audio' && value.audio.size).toBeGreaterThan(0);
  expect(vi.getTimerCount()).toBe(0);
});
it('requests 32 kbps recording to bound upload size', async () => {
  const recorder = createVoiceRecorder(); const result = recorder.record({}); await calibrated();
  expect(Recorder.latest.options.audioBitsPerSecond).toBe(32000);
  recorder.finish(); expect((await result).kind).toBe('audio');
});
it('caps continuous speech at 20 seconds', async () => {
  const result = createVoiceRecorder().record({}); await calibrated(); amplitude = .2;
  // Speech varies within a sentence; a flat level is the hum fixture above.
  for (let i = 0; i < 196; i++) { amplitude = i % 2 ? .12 : .2; await vi.advanceTimersByTimeAsync(100); }
  expect(track.stop).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(50); expect((await result).kind).toBe('audio'); expect(track.stop).toHaveBeenCalledOnce();
});
it.each(['audio/mp4', 'audio/ogg'])('negotiates %s when opus is unavailable and finishes on tap', async type => {
  Recorder.isTypeSupported.mockImplementation(candidate => candidate === type);
  const recorder = createVoiceRecorder(); const result = recorder.record({}); await calibrated(); amplitude = .2;
  await vi.advanceTimersByTimeAsync(200); recorder.finish();
  const value = await result; expect(value.kind === 'audio' && value.audio.type).toBe(type); expect(vi.getTimerCount()).toBe(0);
});
it('stops late permission tracks after cancellation without starting a recorder', async () => {
  let grant!: (value: MediaStream) => void;
  vi.mocked(navigator.mediaDevices.getUserMedia).mockReturnValue(new Promise(resolve => { grant = resolve; }));
  const recorder = createVoiceRecorder(); const result = recorder.record({}).catch(e => e);
  recorder.stop(); grant({ getTracks: () => [track] } as unknown as MediaStream);
  expect((await result).name).toBe('AbortError'); await Promise.resolve();
  expect(track.stop).toHaveBeenCalledOnce(); expect(vi.getTimerCount()).toBe(0);
});
it('cleans up when MediaRecorder fails', async () => {
  const recorder = createVoiceRecorder(); const result = recorder.record({}).catch(e => e); await calibrated();
  Recorder.latest.onerror?.(); expect(await result).toBeInstanceOf(Error); expect(track.stop).toHaveBeenCalledOnce(); expect(Context.instances[0].close).not.toHaveBeenCalled(); expect(vi.getTimerCount()).toBe(0);
});
it('resumes a suspended analyser context in the tap before microphone permission resolves', async () => {
  vi.stubGlobal('AudioContext', class extends Context { state = 'suspended'; });
  vi.mocked(navigator.mediaDevices.getUserMedia).mockReturnValue(new Promise(() => {}));
  const recorder = createVoiceRecorder(); const result = recorder.record({}).catch(e => e);
  expect(Context.instances[0].resume).toHaveBeenCalledOnce(); recorder.stop(); expect((await result).name).toBe('AbortError');
});
it('keeps one running context across sentences and can share it with the player', async () => {
  const audio = createVoiceAudio();
  const player = createVoicePlayer(audio), recorder = createVoiceRecorder(audio);
  player.unlock();
  const first = recorder.record({}); await calibrated(); recorder.finish(); await first;
  const context = Context.instances[0];
  vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 204 })));
  await player.play();
  context.state = 'interrupted';
  const second = recorder.record({}); await calibrated(); recorder.finish(); await second;
  expect(Context.instances).toHaveLength(1);
  expect(context.resume).toHaveBeenCalledOnce();
  expect(context.close).not.toHaveBeenCalled();
});
it.each(['suspended', 'interrupted'])('fails promptly when a %s context cannot resume', async state => {
  vi.stubGlobal('AudioContext', class extends Context { state = state; resume = vi.fn(async () => {}); });
  const result = createVoiceRecorder().record({}).catch(error => error);
  let settled = false; void result.then(() => { settled = true; });
  await vi.advanceTimersByTimeAsync(1100);
  expect(settled).toBe(true);
  expect((await result).message).toMatch(/sound.*paused|enable sound/i);
  expect(vi.getTimerCount()).toBe(0);
});
it('does not hang when the browser never resolves resume', async () => {
  vi.stubGlobal('AudioContext', class extends Context { state = 'suspended'; resume = vi.fn(() => new Promise<void>(() => {})); });
  const result = createVoiceRecorder().record({}).catch(error => error);
  let settled = false; void result.then(() => { settled = true; });
  await vi.advanceTimersByTimeAsync(1100);
  expect(settled).toBe(true);
  expect((await result).message).toMatch(/sound.*paused|enable sound/i);
  expect(vi.getTimerCount()).toBe(0);
});
it('can retry the same context in a new tap after resume never settled', async () => {
  vi.stubGlobal('AudioContext', class extends Context { state = 'suspended'; resume = vi.fn(() => new Promise<void>(() => {})); });
  const audio = createVoiceAudio(), recorder = createVoiceRecorder(audio);
  const first = recorder.record({}).catch(error => error); await vi.advanceTimersByTimeAsync(1100);
  expect((await first).message).toMatch(/sound.*paused/i);
  const context = Context.instances[0];
  context.resume.mockImplementation(async () => { context.state = 'running'; });
  audio.unlock();
  const second = recorder.record({}); await vi.advanceTimersByTimeAsync(100); recorder.finish();
  expect((await second).kind).toBe('audio');
  expect(Context.instances).toHaveLength(1); expect(context.resume).toHaveBeenCalledTimes(2);
});
it('keeps the final MediaRecorder data when stopping tracks also ends recording', async () => {
  const stopTrack = track.stop.getMockImplementation();
  track.stop.mockImplementation(() => { if (Recorder.latest.state === 'recording') { Recorder.latest.state = 'inactive'; setTimeout(() => Recorder.latest.ondataavailable?.({ data: new Blob(['final bytes']) }), 0); } });
  const recorder = createVoiceRecorder(); const result = recorder.record({}); await calibrated(); amplitude = .2;
  await vi.advanceTimersByTimeAsync(200); recorder.finish(); await vi.advanceTimersByTimeAsync(0);
  const value = await result;
  expect(value.kind === 'audio' && value.audio.size).toBeGreaterThan(0);
  track.stop.mockImplementation(stopTrack ?? (() => {}));
});
