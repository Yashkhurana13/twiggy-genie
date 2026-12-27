import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createVoiceLoop, type VoiceSnapshot, type VoiceTurnResult } from '@/lib/voice-loop';
import type { VoiceRecorder } from '@/lib/voice-recorder';
import { ApiError } from '@/lib/chat-client';
import { VoiceAudioError } from '@/lib/voice-recorder';
function deferred<T>() { let resolve!: (value: T) => void; return { promise: new Promise<T>(r => { resolve = r; }), resolve }; }
function setup() {
  const recorded = deferred<{ kind: 'audio'; audio: Blob } | { kind: 'no-speech' }>();
  const transcription = deferred<{ text: string; confident: boolean }>(); const turn = deferred<VoiceTurnResult>(); const playback = deferred<void>();
  const recorder = { record: vi.fn<VoiceRecorder['record']>(() => new Promise(() => {})).mockReturnValueOnce(recorded.promise), finish: vi.fn(), stop: vi.fn() };
  const player = { play: vi.fn(() => playback.promise), stop: vi.fn() };
  const transcribe = vi.fn<(audio: Blob, language: string, signal: AbortSignal) => Promise<{ text: string; confident: boolean }>>(() => transcription.promise); const send = vi.fn(() => turn.promise);
  let snapshot!: VoiceSnapshot;
  const onSignIn = vi.fn(), onFallback = vi.fn(), bill = vi.fn<() => string | undefined>(() => undefined);
  const loop = createVoiceLoop({ recorder, player, transcribe, send, language: () => 'hi-IN', onChange: value => { snapshot = value; }, onSignIn, onFallback, bill });
  return { loop, recorder, player, transcribe, send, recorded, transcription, turn, playback, onSignIn, onFallback, bill, state: () => snapshot };
}
async function flush() { await vi.advanceTimersByTimeAsync(0); }
async function thinking(s: ReturnType<typeof setup>) { s.loop.start(); s.recorded.resolve({ kind: 'audio', audio: new Blob(['words']) }); await flush(); s.transcription.resolve({ text: 'dosa please', confident: true }); await flush(); }
beforeEach(() => vi.useFakeTimers()); afterEach(() => vi.useRealTimers());
it('transcribes in the selected language, sends via voice, waits for done and playback before listening again', async () => {
  const s = setup(); await thinking(s);
  expect(s.transcribe).toHaveBeenCalledWith(expect.any(Blob), 'hi-IN', expect.any(AbortSignal));
  expect(s.send).toHaveBeenCalledWith({ text: 'dosa please', via: 'voice' }, expect.any(AbortSignal));
  expect(s.player.play).not.toHaveBeenCalled(); expect(s.state().state).toBe('thinking');
  s.turn.resolve({ done: true }); await flush(); expect(s.state().state).toBe('speaking'); expect(s.recorder.stop).toHaveBeenCalled(); expect(s.recorder.record).toHaveBeenCalledOnce();
  s.playback.resolve(); await flush(); expect(s.state().state).toBe('listening'); expect(s.recorder.record).toHaveBeenCalledTimes(2); s.loop.end();
});
it.each(['yes', 'haan', 'हाँ', 'haan kar do'])('ends without sending an uncertain affirmation while a bill is waiting: %s', async text => {
  const s = setup(); s.bill.mockReturnValue('bill-code'); s.loop.start();
  s.recorded.resolve({ kind: 'audio', audio: new Blob(['words']) }); await flush();
  s.transcription.resolve({ text, confident: false }); await flush();
  expect(s.send).not.toHaveBeenCalled(); expect(s.player.play).not.toHaveBeenCalled();
  expect(s.state().state).toBe('idle');
  expect(s.state().message).toBe("I'm not sure I heard you. Tap the button to order, or say it again.");
  expect(s.recorder.record).toHaveBeenCalledOnce(); expect(s.recorder.stop).toHaveBeenCalled();
});
it.each([
  { text: 'yes', confident: true, waiting: true },
  { text: 'yes', confident: false, waiting: false },
  { text: 'no', confident: false, waiting: true },
  { text: 'dosa please', confident: false, waiting: true },
])('sends allowed voice turns: %j', async ({ text, confident, waiting }) => {
  const s = setup(); s.bill.mockReturnValue(waiting ? 'bill-code' : undefined); s.loop.start();
  s.recorded.resolve({ kind: 'audio', audio: new Blob(['words']) }); await flush();
  s.transcription.resolve({ text, confident }); await flush();
  expect(s.send).toHaveBeenCalledExactlyOnceWith({ text, via: 'voice' }, expect.any(AbortSignal)); s.loop.end();
});
it('checks the current bill when transcription completes', async () => {
  const s = setup(); s.loop.start(); s.recorded.resolve({ kind: 'audio', audio: new Blob(['words']) }); await flush();
  s.bill.mockReturnValue('bill-code'); s.transcription.resolve({ text: 'yes', confident: false }); await flush();
  expect(s.send).not.toHaveBeenCalled(); expect(s.state().state).toBe('idle');
});
it.each(['recording', 'transcribing', 'sending', 'speaking'])('ignores late answers after End during %s, including a newer round', async phase => {
  const s = setup(); s.loop.start();
  if (phase !== 'recording') { s.recorded.resolve({ kind: 'audio', audio: new Blob(['words']) }); await flush(); }
  if (phase === 'sending' || phase === 'speaking') { s.transcription.resolve({ text: 'yes', confident: true }); await flush(); }
  if (phase === 'speaking') { s.turn.resolve({ done: true }); await flush(); }
  s.loop.end(); const sent = s.send.mock.calls.length, played = s.player.play.mock.calls.length;
  s.recorded.resolve({ kind: 'audio', audio: new Blob(['late']) }); s.transcription.resolve({ text: 'late yes', confident: true }); s.turn.resolve({ done: true }); s.playback.resolve(); await flush();
  expect(s.state().state).toBe('idle'); expect(s.send).toHaveBeenCalledTimes(sent); expect(s.player.play).toHaveBeenCalledTimes(played); expect(s.recorder.record).toHaveBeenCalledOnce();
});
it('ignores an older transcription after a new conversation starts', async () => {
  const s = setup(); s.loop.start(); s.recorded.resolve({ kind: 'audio', audio: new Blob() }); await flush(); s.loop.end();
  s.recorder.record.mockReturnValue(new Promise(() => {})); s.loop.start(); s.transcription.resolve({ text: 'old order', confident: true }); await flush();
  expect(s.send).not.toHaveBeenCalled(); expect(s.state().state).toBe('listening'); s.loop.end();
});
it('finishes on the first quick tap and ignores the second while thinking', async () => {
  const s = setup(); s.loop.start(); s.loop.tap(); s.loop.tap(); expect(s.recorder.finish).toHaveBeenCalledOnce(); expect(s.state().state).toBe('thinking'); s.loop.end();
});
it('interrupts speech on tap and ignores its late completion', async () => {
  const s = setup(); await thinking(s); s.turn.resolve({ done: true }); await flush();
  s.recorder.record.mockReturnValue(new Promise(() => {})); s.loop.tap(); s.playback.resolve(); await flush();
  expect(s.player.stop).toHaveBeenCalled(); expect(s.recorder.record).toHaveBeenCalledTimes(2); expect(s.state().state).toBe('listening'); s.loop.end();
});
it.each([{ done: true, orderPlaced: true }, { done: true, secondConfirmation: true }])('speaks then idles for $orderPlaced / $secondConfirmation', async outcome => {
  const s = setup(); await thinking(s); s.turn.resolve(outcome); await flush(); expect(s.player.play).toHaveBeenCalledOnce();
  s.playback.resolve(); await flush(); expect(s.state().state).toBe('idle'); expect(s.recorder.record).toHaveBeenCalledOnce();
  if (outcome.secondConfirmation) expect(s.state().message).toBe('Tap the button to confirm this order.');
});
it('ends without transcribing when no speech is detected', async () => {
  const s = setup(); s.loop.start(); s.recorded.resolve({ kind: 'no-speech' }); await flush(); expect(s.state().state).toBe('idle'); expect(s.state().message).toMatch(/hear/i); expect(s.transcribe).not.toHaveBeenCalled();
});
it('listens again on an empty transcript and ends after two', async () => {
  const s = setup(); s.transcribe.mockResolvedValue({ text: '', confident: false }); s.recorder.record.mockResolvedValue({ kind: 'audio', audio: new Blob() }); s.loop.start(); s.recorded.resolve({ kind: 'audio', audio: new Blob() }); await flush();
  expect(s.recorder.record).toHaveBeenCalledTimes(2); expect(s.send).not.toHaveBeenCalled(); expect(s.state().state).toBe('idle');
});
it('lets a card interrupt listening and resume after its reply', async () => {
  const s = setup(); s.loop.start(); s.loop.turn({ choose_dish_id: 'dosa', via: 'typed' }); await flush();
  expect(s.recorder.stop).toHaveBeenCalled(); expect(s.send).toHaveBeenCalledWith({ choose_dish_id: 'dosa', via: 'typed' }, expect.any(AbortSignal));
  s.recorder.record.mockReturnValue(new Promise(() => {})); s.turn.resolve({ done: true }); await flush(); s.playback.resolve(); await flush(); expect(s.state().state).toBe('listening'); s.loop.end();
});
it.each([{ choose_dish_id: 'dosa', via: 'typed' as const }, { action: 'confirm' as const, bill: 'bill', via: 'typed' as const }])('lets a tapped turn replace pending transcription: %j', async input => {
  const s = setup(); s.loop.start(); s.recorded.resolve({ kind: 'audio', audio: new Blob(['words']) }); await flush();
  const signal = s.transcribe.mock.calls[0][2];
  s.loop.turn(input); await flush();
  expect(signal.aborted).toBe(true);
  expect(s.send).toHaveBeenCalledExactlyOnceWith(input, expect.any(AbortSignal));
  s.transcription.resolve({ text: 'late yes', confident: true }); await flush();
  expect(s.send).toHaveBeenCalledTimes(1);
  s.turn.resolve({ done: true }); await flush(); expect(s.state().state).toBe('speaking');
  s.playback.resolve(); await flush(); expect(s.state().state).toBe('listening'); s.loop.end();
});
it('does not replace a turn already sent to Genie or start another recording until it finishes', async () => {
  const s = setup(); await thinking(s);
  s.loop.turn({ choose_dish_id: 'other', via: 'typed' }); expect(s.send).toHaveBeenCalledTimes(1);
  s.loop.end(); s.loop.start(); await flush();
  expect(s.state().state).toBe('idle'); expect(s.recorder.record).toHaveBeenCalledOnce();
  s.turn.resolve({ done: true, orderPlaced: true }); await flush();
  expect(s.player.play).not.toHaveBeenCalled();
  s.loop.start(); expect(s.recorder.record).toHaveBeenCalledTimes(2); s.loop.end();
});
it('shows the paused sound message instead of waiting for a silent analyser', async () => {
  const s = setup(); s.recorder.record.mockReset().mockRejectedValue(new VoiceAudioError());
  s.loop.start(); await flush();
  expect(s.state().state).toBe('idle'); expect(s.state().message).toMatch(/sound.*paused/i);
  expect(s.transcribe).not.toHaveBeenCalled();
});
it.each([429, 503, 401])('handles HTTP %s from transcribe', async status => {
  const s = setup(); s.transcribe.mockRejectedValue(new ApiError('down', status)); s.loop.start(); s.recorded.resolve({ kind: 'audio', audio: new Blob() }); await flush();
  expect(s.state().state).toBe('idle'); expect(s.send).not.toHaveBeenCalled();
  if (status === 401) expect(s.onSignIn).toHaveBeenCalledOnce();
  else expect(s.state().message).toBe('Voice is busy right now. You can still type.');
  expect(s.onFallback).toHaveBeenCalledTimes(status === 503 ? 1 : 0);
});
it.each([['NotAllowedError', /allow microphone/i], ['NotFoundError', /no microphone/i], ['NotReadableError', /microphone is busy/i]])('explains %s', async (name, message) => {
  const s = setup(); s.recorder.record.mockReset().mockRejectedValue(new DOMException('', name)); s.loop.start(); await flush(); expect(s.state().state).toBe('idle'); expect(s.state().message).toMatch(message);
});
