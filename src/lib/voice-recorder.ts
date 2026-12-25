export type Recording = { kind: 'audio'; audio: Blob } | { kind: 'no-speech' };
export type VoiceRecorder = { record(options: { onLevel?(value: number): void }): Promise<Recording>; finish(): void; stop(): void };
type AudioWindow = Window & { webkitAudioContext?: typeof AudioContext };
export function audioContextConstructor(): typeof AudioContext | undefined {
  return typeof window === 'undefined' ? undefined : window.AudioContext ?? (window as AudioWindow).webkitAudioContext;
}
export class VoiceAudioError extends Error {
  constructor() { super('Sound is paused. Tap the mic to try again, or type.'); }
}
export function createVoiceAudio() {
  let context: AudioContext | undefined;
  let resuming: Promise<void> | undefined;
  function unlock() {
    try {
      const Constructor = audioContextConstructor();
      if (!Constructor) return;
      context ??= new Constructor();
      if (context.state !== 'running' && !resuming) {
        const attempt = context.resume().catch(() => {}).finally(() => { if (resuming === attempt) resuming = undefined; });
        resuming = attempt;
      }
    } catch { /* running() reports unavailable sound to the user. */ }
  }
  return {
    unlock,
    async running(): Promise<AudioContext> {
      unlock();
      const attempt = resuming;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        if (attempt) await Promise.race([attempt, new Promise<void>(resolve => { timer = setTimeout(resolve, 1000); })]);
        if (!context || context.state !== 'running') throw new VoiceAudioError();
        return context;
      } finally { clearTimeout(timer); if (resuming === attempt) resuming = undefined; }
    },
  };
}
const formats = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg'];
export function recordingAvailable(): boolean {
  return typeof navigator !== 'undefined' && Boolean(typeof navigator.mediaDevices?.getUserMedia === 'function' && typeof MediaRecorder !== 'undefined' && audioContextConstructor() && formats.some(type => MediaRecorder.isTypeSupported(type)));
}
export function createVoiceRecorder(audio = createVoiceAudio()): VoiceRecorder {
  let finish = () => {};
  let stop = () => {};
  return {
    finish: () => finish(), stop: () => stop(),
    record({ onLevel }) {
      stop();
      return new Promise<Recording>((resolve, reject) => {
        let ended = false, finishing = false, speech = false, cleaned = false, noSpeechTimeout = false;
        let stream: MediaStream | undefined, context: AudioContext | undefined, source: MediaStreamAudioSourceNode | undefined, analyser: AnalyserNode | undefined, recorder: MediaRecorder | undefined;
        let sampleTimer: ReturnType<typeof setInterval> | undefined;
        let silenceTimer: ReturnType<typeof setTimeout> | undefined;
        let capTimer: ReturnType<typeof setTimeout> | undefined;
        const chunks: Blob[] = [];
        function clean() {
          if (cleaned) return;
          cleaned = true;
          clearInterval(sampleTimer); clearTimeout(silenceTimer); clearTimeout(capTimer);
          stream?.getTracks().forEach(track => track.stop());
          source?.disconnect(); analyser?.disconnect();
          onLevel?.(0);
        }
        function settle(error?: unknown) {
          if (ended) return;
          ended = true;
          if (recorder) {
            recorder.ondataavailable = null; recorder.onstop = null; recorder.onerror = null;
            if (recorder.state !== 'inactive') recorder.stop();
          }
          clean();
          if (error) reject(error);
          else resolve(!noSpeechTimeout && chunks.some(chunk => chunk.size) ? { kind: 'audio', audio: new Blob(chunks, { type: recorder?.mimeType }) } : { kind: 'no-speech' });
        }
        stop = () => settle(new DOMException('Voice stopped', 'AbortError'));
        finish = () => {
          if (ended || finishing) return;
          finishing = true;
          // Permission can still be pending when the user taps again.
          if (!recorder) { settle(); return; }
          if (recorder.state !== 'inactive') recorder.stop(); else settle();
          clean();
        };
        void (async () => {
          try {
            const [running] = await Promise.all([
              audio.running(),
              navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } }).then(granted => {
                if (ended) granted.getTracks().forEach(track => track.stop());
                else stream = granted;
              }),
            ]);
            if (ended || !stream) return;
            context = running;
            const mimeType = formats.find(type => MediaRecorder.isTypeSupported(type));
            if (!mimeType) throw new Error('Voice recording is unavailable. You can still type.');
            source = context.createMediaStreamSource(stream); analyser = context.createAnalyser(); analyser.fftSize = 2048; source.connect(analyser);
            recorder = new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 32000 });
            recorder.ondataavailable = event => { if (!ended && event.data.size) chunks.push(event.data); };
            recorder.onstop = () => settle();
            recorder.onerror = () => settle(new Error('Couldn’t record your voice. Please try again or type.'));
            recorder.start();
            const samples = new Float32Array(analyser.fftSize);
            const started = Date.now();
            // Start listening immediately. A rolling minimum avoids calibrating on
            // the first word; freeze its floor once speech has been heard.
            const levels = [{ at: started, level: 0 }];
            let smoothed = 0, speechFloor = Infinity, peak = 0, previous = 0, lastChange = started;
            let aboveSince: number | undefined, quietSince: number | undefined;
            sampleTimer = setInterval(() => {
              if (ended || finishing || !analyser) return;
              analyser.getFloatTimeDomainData(samples);
              const rms = Math.sqrt(samples.reduce((sum, n) => sum + n * n, 0) / samples.length);
              const now = Date.now();
              if (Math.abs(rms - previous) > Math.max(.003, previous * .1)) lastChange = now;
              previous = rms;
              smoothed = smoothed * .8 + rms * .2;
              levels.push({ at: now, level: smoothed });
              while (levels[0].at < now - 1000) levels.shift();
              const floor = Math.min(speechFloor, ...levels.map(value => value.level));
              const threshold = Math.max(.012, Math.min(.04, floor * 2.5));
              onLevel?.(Math.min(1, Math.max(0, (rms - floor) * 5)));
              // A steady fan, even one switched on mid-sentence, has no falling
              // envelope. Require both duration and modulation, not just volume.
              if (aboveSince !== undefined && now - aboveSince >= 150 && rms < peak * .8) {
                speech = true; speechFloor = Math.min(speechFloor, floor); clearTimeout(silenceTimer);
              }
              if (rms > threshold) {
                aboveSince ??= now; peak = Math.max(peak, rms);
              } else {
                aboveSince = undefined; peak = 0;
              }
              if (speech) {
                if (rms > threshold && now - lastChange < 150) quietSince = undefined;
                else { quietSince ??= now; if (now - quietSince >= 1100) finish(); }
              }
            }, 25);
            silenceTimer = setTimeout(() => { if (!speech) { noSpeechTimeout = true; finish(); } }, 8000);
            capTimer = setTimeout(() => finish(), 20000);
          } catch (error) { settle(error); }
        })();
      });
    },
  };
}
