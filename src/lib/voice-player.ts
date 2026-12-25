import { ApiError } from './chat-client';
import { speechAvailable } from './voice';
import { createVoiceAudio } from './voice-recorder';

export function createVoicePlayer(sharedAudio = createVoiceAudio()) {
  let cancel: (() => void) | undefined;
  function stop() { cancel?.(); }
  return {
    unlock: sharedAudio.unlock, stop,
    async play(): Promise<void> {
      stop();
      const abort = new AbortController();
      const sources = new Set<AudioBufferSourceNode>();
      let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let utterance: SpeechSynthesisUtterance | undefined;
      let rejectStopped!: (error: unknown) => void;
      const stopped = new Promise<never>((_, reject) => { rejectStopped = reject; });
      const stopThis = () => {
        if (abort.signal.aborted) return;
        abort.abort(); clearTimeout(timer);
        if (reader) void reader.cancel().catch(() => {});
        for (const source of sources) { source.onended = null; source.stop(); source.disconnect(); }
        sources.clear();
        if (utterance) { utterance.onend = null; utterance.onerror = null; window.speechSynthesis.cancel(); }
        rejectStopped(new DOMException('Voice stopped', 'AbortError'));
      };
      cancel = stopThis;
      const check = () => { if (abort.signal.aborted) throw new DOMException('Voice stopped', 'AbortError'); };
      const work = async () => {
        const response = await fetch('/api/voice/speak', { method: 'POST', signal: abort.signal });
        check();
        if (!response.ok) throw new ApiError('Voice is unavailable.', response.status);
        if (response.status === 204) return;
        if (response.headers.get('Content-Type')?.includes('application/json')) {
          const value: { text: string; language: string } = await response.json(); check();
          if (!value.text || !speechAvailable()) return;
          await new Promise<void>((resolve, reject) => {
            utterance = new SpeechSynthesisUtterance(value.text); utterance.lang = value.language;
            const voices = window.speechSynthesis.getVoices?.() ?? [];
            const voice = voices.find(voice => voice.lang.toLowerCase() === value.language.toLowerCase()) ?? voices.find(voice => voice.lang.split('-')[0] === value.language.split('-')[0]);
            if (voice) utterance.voice = voice;
            utterance.onend = () => resolve(); utterance.onerror = () => reject(new Error('Couldn’t read this reply.'));
            window.speechSynthesis.speak(utterance);
          });
          return;
        }
        if (!response.headers.get('Content-Type')?.startsWith('audio/l16')) throw new Error('Unreadable voice response.');
        if (!response.body) throw new Error('Unreadable voice response.');
        const audio = await sharedAudio.running(); check();
        reader = response.body.getReader();
        let odd: number | undefined, pending: number[] = [], started = false, next = 0, ended = false;
        let drained = () => {};
        const finished = new Promise<void>(resolve => { drained = resolve; });
        function schedule() {
          clearTimeout(timer); timer = undefined;
          if (abort.signal.aborted || !pending.length) return;
          const buffer = audio.createBuffer(1, pending.length, 24000);
          buffer.getChannelData(0).set(pending); pending = [];
          const source = audio.createBufferSource(); source.buffer = buffer; source.connect(audio.destination); sources.add(source);
          // A short lead absorbs initial jitter; late chunks restart at the live clock.
          const at = Math.max(next, audio.currentTime + (started ? .01 : .04));
          next = at + buffer.duration; started = true;
          source.onended = () => { sources.delete(source); source.disconnect(); if (ended && sources.size === 0) drained(); };
          source.start(at);
        }
        while (true) {
          const chunk = await reader.read(); check();
          if (chunk.done) break;
          const bytes = chunk.value;
          let index = 0;
          if (odd !== undefined && bytes.length) { const n = odd | bytes[0] << 8; pending.push((n >= 32768 ? n - 65536 : n) / 32768); odd = undefined; index = 1; }
          for (; index + 1 < bytes.length; index += 2) { const n = bytes[index] | bytes[index + 1] << 8; pending.push((n >= 32768 ? n - 65536 : n) / 32768); }
          if (index < bytes.length) odd = bytes[index];
          if (started || pending.length >= 1920) schedule();
          else if (pending.length && !timer) timer = setTimeout(schedule, 80);
        }
        schedule(); ended = true;
        if (sources.size) await finished;
      };
      try { await Promise.race([work(), stopped]); }
      finally {
        clearTimeout(timer);
        if (cancel === stopThis) cancel = undefined;
        if (reader) { void reader.cancel().catch(() => {}); reader.releaseLock(); }
        for (const source of sources) { source.onended = null; source.stop(); source.disconnect(); }
        if (utterance) { utterance.onend = null; utterance.onerror = null; }
      }
    },
  };
}
