import { audioContextConstructor, createVoiceAudio } from './voice-recorder';

export type LiveVoiceAudio = {
  start(callbacks: { onAudio(data: string, level: number): void; onError(): void }): Promise<void>;
  stop(): void;
  mute(value: boolean): void;
  play(data: string): void;
  clear(): void;
  drained(): Promise<void>;
  wait(language: string): Promise<void>;
  stopWait(): void;
};
export function liveAudioAvailable() {
  return typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia && !!audioContextConstructor()
    && typeof AudioWorkletNode !== 'undefined' && typeof WebSocket !== 'undefined';
}
function base64(bytes: Uint8Array) {
  let text = '';
  for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(text);
}
export function createLiveVoiceAudio(shared = createVoiceAudio(), fetcher: typeof fetch = (...args) => fetch(...args)): LiveVoiceAudio {
  let epoch = 0;
  let context: AudioContext | undefined, stream: MediaStream | undefined;
  let source: MediaStreamAudioSourceNode | undefined, worklet: AudioWorkletNode | undefined, silent: GainNode | undefined;
  let next = 0, waitAbort: AbortController | undefined;
  const sources = new Map<AudioBufferSourceNode, boolean>();
  const drains = new Set<() => void>();
  function notify() { if (!sources.size) { for (const resolve of drains) resolve(); drains.clear(); } }
  function remove(node: AudioBufferSourceNode, stop = false) {
    node.onended = null;
    if (stop) node.stop();
    node.disconnect(); sources.delete(node); notify();
  }
  function stopWait() {
    waitAbort?.abort(); waitAbort = undefined;
    for (const [node, waiting] of sources) if (waiting) remove(node, true);
  }
  function clear() {
    stopWait();
    for (const node of sources.keys()) remove(node, true);
    next = 0; notify();
  }
  function stop() {
    ++epoch; clear();
    stream?.getTracks().forEach(track => track.stop()); stream = undefined;
    source?.disconnect(); source = undefined;
    if (worklet) { worklet.port.onmessage = null; worklet.onprocessorerror = null; worklet.port.close(); worklet.disconnect(); worklet = undefined; }
    silent?.disconnect(); silent = undefined; context = undefined;
  }
  function pcm(bytes: Uint8Array, waiting = false) {
    if (!context || bytes.byteLength < 2) return;
    const length = Math.floor(bytes.byteLength / 2);
    const buffer = context.createBuffer(1, length, 24000);
    const floats = buffer.getChannelData(0);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let i = 0; i < length; i++) floats[i] = view.getInt16(i * 2, true) / 32768;
    const node = context.createBufferSource(); node.buffer = buffer; node.connect(context.destination);
    sources.set(node, waiting);
    const at = waiting ? context.currentTime : next && next >= context.currentTime ? next : context.currentTime + (next ? .3 : .35);
    if (!waiting) next = at + buffer.duration;
    node.onended = () => remove(node); node.start(at);
  }
  return {
    stop, clear, stopWait,
    mute(value) { stream?.getTracks().forEach(track => { track.enabled = !value; }); },
    async start(callbacks) {
      stop(); const ticket = epoch;
      try {
        if (typeof AudioWorkletNode === 'undefined') throw new Error('AudioWorklet unavailable');
        const granted = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
        if (ticket !== epoch) { granted.getTracks().forEach(track => track.stop()); return; }
        stream = granted;
        const running = await shared.running();
        if (ticket !== epoch) return;
        context = running;
        await context.audioWorklet.addModule('/voice-mic.js');
        if (ticket !== epoch) return;
        source = context.createMediaStreamSource(granted);
        worklet = new AudioWorkletNode(context, 'voice-mic', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
        worklet.port.onmessage = (event: MessageEvent<{ pcm: ArrayBuffer; level: number }>) => {
          if (ticket === epoch) callbacks.onAudio(base64(new Uint8Array(event.data.pcm)), event.data.level);
        };
        worklet.onprocessorerror = () => { if (ticket === epoch) callbacks.onError(); };
        // Keep the processor in the rendering graph without monitoring the mic.
        silent = context.createGain(); silent.gain.value = 0;
        source.connect(worklet); worklet.connect(silent); silent.connect(context.destination);
      } catch (error) { if (ticket === epoch) stop(); throw error; }
    },
    play(data) {
      stopWait();
      const bytes = Uint8Array.from(atob(data), character => character.charCodeAt(0));
      pcm(bytes);
    },
    drained() { return sources.size ? new Promise<void>(resolve => { drains.add(resolve); }) : Promise.resolve(); },
    async wait(language) {
      stopWait(); const abort = new AbortController(); waitAbort = abort;
      try {
        const response = await fetcher(`/voice/wait-${language === 'hi-IN' ? 'hi' : 'en'}.wav`, { signal: abort.signal });
        if (!response.ok) return;
        const data = new Uint8Array(await response.arrayBuffer());
        if (abort.signal.aborted || data.length < 44) return;
        const view = new DataView(data.buffer);
        const text = (start: number, end: number) => String.fromCharCode(...data.subarray(start, end));
        const size = view.getUint32(40, true);
        if (text(0, 4) !== 'RIFF' || text(8, 12) !== 'WAVE' || text(12, 16) !== 'fmt ' || text(36, 40) !== 'data'
          || view.getUint32(16, true) !== 16 || view.getUint16(20, true) !== 1 || view.getUint16(22, true) !== 1
          || view.getUint32(24, true) !== 24000 || view.getUint16(34, true) !== 16 || size % 2 || size > data.length - 44) return;
        pcm(data.subarray(44, 44 + size), true);
      } catch { /* Missing or broken waiting cues do not interrupt a conversation. */ }
    },
  };
}
