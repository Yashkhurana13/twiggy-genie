import { ApiError, type Turn } from './chat-client';
import { VoiceAudioError, type VoiceRecorder } from './voice-recorder';
import { readAnswer } from '@/genie/confirm';
import type { Transcription } from './voice';
export type VoiceSnapshot = { state: 'idle' | 'listening' | 'thinking' | 'speaking'; level: number; heard: string; message: string };
export type VoiceTurnResult = { done: boolean; orderPlaced?: boolean; secondConfirmation?: boolean };
type Dependencies = { recorder: VoiceRecorder; player: { play(): Promise<void>; stop(): void }; transcribe(audio: Blob, language: string, signal: AbortSignal): Promise<Transcription>; send(input: Turn, signal: AbortSignal): Promise<VoiceTurnResult>; language(): string; billWaiting(): boolean; onChange(value: VoiceSnapshot): void; onSignIn(): void; onFallback?(): void };
export function microphoneMessage(error: unknown): string {
  if (error instanceof VoiceAudioError) return error.message;
  const name = error instanceof Error || error instanceof DOMException ? error.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'Allow microphone access to talk to Genie. You can still type.';
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') return 'No microphone was found. Connect one or type your message.';
  if (name === 'NotReadableError' || name === 'TrackStartError') return 'Your microphone is busy. Close other apps using it or type your message.';
  return 'Couldn’t use voice right now. Please try again or type.';
}
export function createVoiceLoop(deps: Dependencies) {
  let snapshot: VoiceSnapshot = { state: 'idle', level: 0, heard: '', message: '' };
  let round = 0, empty = 0, sending = false;
  let controller: AbortController | undefined;
  const change = (value: Partial<VoiceSnapshot>) => { snapshot = { ...snapshot, ...value }; deps.onChange(snapshot); };
  function cancel() { ++round; controller?.abort(); deps.recorder.stop(); deps.player.stop(); }
  function end(message = '') { cancel(); change({ state: 'idle', level: 0, message }); }
  const current = (id: number) => id === round && !controller?.signal.aborted;
  function fail(error: unknown, id: number, transcribing = false) {
    if (!current(id)) return;
    if (error instanceof ApiError && error.status === 401) { end(); deps.onSignIn(); }
    else if (error instanceof ApiError && (error.status === 429 || error.status === 503)) {
      end('Voice is busy right now. You can still type.');
      if (transcribing && error.status === 503) deps.onFallback?.();
    } else end(microphoneMessage(error));
  }
  async function reply(input: Turn, id: number, signal: AbortSignal) {
    sending = true;
    let result: VoiceTurnResult;
    try { result = await deps.send(input, signal); }
    finally { sending = false; }
    if (!current(id)) return;
    if (!result.done) { end(result.secondConfirmation ? 'Tap the button to confirm this order.' : 'You can still type your message.'); return; }
    deps.recorder.stop(); change({ state: 'speaking', level: 0 });
    await deps.player.play();
    if (!current(id)) return;
    if (result.secondConfirmation) end('Tap the button to confirm this order.');
    else if (result.orderPlaced) end();
    else listen();
  }
  function listen() {
    cancel(); const id = round; controller = new AbortController(); const signal = controller.signal;
    change({ state: 'listening', level: 0, message: '' });
    void (async () => {
      let transcribing = false;
      try {
        const result = await deps.recorder.record({ onLevel: level => { if (current(id)) change({ level }); } });
        if (!current(id)) return;
        if (result.kind === 'no-speech') { end('I didn’t hear anything. Tap the mic to try again, or type.'); return; }
        change({ state: 'thinking', level: 0 }); transcribing = true;
        const transcription = await deps.transcribe(result.audio, deps.language(), signal);
        const text = transcription.text.trim();
        if (!current(id)) return;
        transcribing = false;
        if (!text) {
          if (++empty >= 2) end('I couldn’t hear you clearly. Tap the mic to try again, or type.'); else listen();
          return;
        }
        empty = 0; change({ heard: text });
        if (deps.billWaiting() && readAnswer(text) === 'yes' && !transcription.confident) {
          end("I'm not sure I heard you. Tap the button to order, or say it again."); return;
        }
        await reply({ text, via: 'voice' }, id, signal);
      } catch (error) { fail(error, id, transcribing); }
    })();
  }
  return {
    end,
    start() { if (snapshot.state === 'idle' && !sending) { empty = 0; listen(); } },
    tap() {
      if (snapshot.state === 'listening') { change({ state: 'thinking', level: 0 }); deps.recorder.finish(); }
      else if (snapshot.state === 'speaking') listen();
    },
    turn(input: Turn) {
      if (snapshot.state === 'idle' || sending) return;
      cancel(); const id = round; controller = new AbortController(); change({ state: 'thinking', level: 0 });
      void reply(input, id, controller.signal).catch(error => fail(error, id));
    },
  };
}
