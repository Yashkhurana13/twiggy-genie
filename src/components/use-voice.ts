'use client';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ApiError, type Turn } from '@/lib/chat-client';
import { createRecognition, recognitionAvailable, transcribe, type Recognition } from '@/lib/voice';
import { audioContextConstructor, createVoiceAudio, createVoiceRecorder, recordingAvailable, VoiceAudioError } from '@/lib/voice-recorder';
import { createVoicePlayer } from '@/lib/voice-player';
import { createVoiceLoop, microphoneMessage, type VoiceSnapshot, type VoiceTurnResult } from '@/lib/voice-loop';
import { createLiveVoice, type LiveStatus } from '@/lib/voice-live';
import { createLiveVoiceAudio, liveAudioAvailable } from '@/lib/voice-live-audio';
const subscribe = () => () => {};
const unavailable = () => false;
const micAvailable = () => liveAudioAvailable() || recordingAvailable() || recognitionAvailable();
const outputAvailable = () => Boolean(audioContextConstructor()) || (typeof window !== 'undefined' && 'speechSynthesis' in window);
const consentKey = 'twiggy:voice-consent-v3';
function remember(value: string) { try { localStorage.setItem(consentKey, value); } catch {} }
type Options = { enabled: boolean; identity?: string; bill?: string; send(input: Turn, signal: AbortSignal): Promise<VoiceTurnResult>; onDraft(text: string): void; onSignIn(): void };
export default function useVoice(options: Options) {
  const latest = useRef(options);
  const [snapshot, setSnapshot] = useState<VoiceSnapshot>({ state: 'idle', level: 0, heard: '', message: '' });
  const [liveStatus, setLiveStatus] = useState<LiveStatus>({ live: false, connecting: false, muted: false });
  const [consent, setConsent] = useState(false);
  const [language, setLanguage] = useState('en-IN');
  const [readAloud, setReadAloud] = useState(false);
  const [dictating, setDictating] = useState(false);
  const [typedSpeaking, setTypedSpeaking] = useState(false);
  const recognition = useRef<Recognition | null>(null);
  const epoch = useRef(0);
  const accepted = useRef(false);
  const languageRef = useRef(language);
  useLayoutEffect(() => { latest.current = options; languageRef.current = language; });
  const canListen = useSyncExternalStore(subscribe, micAvailable, unavailable);
  const canSpeak = useSyncExternalStore(subscribe, outputAvailable, unavailable);
  const stopDictation = useCallback(() => {
    const mic = recognition.current; recognition.current = null; mic?.abort(); setDictating(false);
  }, []);
  const visible = () => latest.current.enabled && document.visibilityState !== 'hidden';
  const [resources] = useState(() => {
    const audio = createVoiceAudio();
    const player = createVoicePlayer(audio);
    const recorder = createVoiceRecorder(audio);
    function dictate() {
      if (!visible()) return;
      const mic = createRecognition(languageRef.current);
      if (!mic) return;
      recognition.current = mic;
      mic.onresult = event => {
        if (recognition.current !== mic || !visible()) return;
        const text = Array.from(event.results).map(result => result[0]?.transcript ?? '').join(' ').trim();
        stopDictation(); latest.current.onDraft(text);
        setSnapshot(value => ({ ...value, heard: text, message: '' }));
      };
      mic.onerror = event => {
        if (recognition.current !== mic) return;
        stopDictation();
        const name = event.error === 'not-allowed' || event.error === 'service-not-allowed' ? 'NotAllowedError' : event.error === 'audio-capture' ? 'NotFoundError' : '';
        setSnapshot(value => ({ ...value, message: microphoneMessage(new DOMException('', name)) }));
      };
      mic.onend = () => { if (recognition.current === mic) { recognition.current = null; setDictating(false); } };
      try { mic.start(); setDictating(true); } catch (error) { stopDictation(); setSnapshot(value => ({ ...value, message: microphoneMessage(error) })); }
    }
    const loop = createVoiceLoop({ recorder, player, transcribe, language: () => languageRef.current,
      bill: () => latest.current.bill,
      send: (input, signal) => latest.current.send(input, signal), onChange: setSnapshot,
      onSignIn: () => latest.current.onSignIn(), onFallback: dictate,
    });
    let liveActive = false;
    function fallback() {
      if (!visible()) return;
      if (recordingAvailable()) loop.start(); else dictate();
    }
    const live = createLiveVoice({ audio: createLiveVoiceAudio(audio),
      fetch: (...args) => fetch(...args), connect: url => new WebSocket(url),
      timers: {
        setTimeout: ((...args: Parameters<typeof setTimeout>) => setTimeout(...args)) as typeof setTimeout,
        clearTimeout: (...args) => clearTimeout(...args),
      },
      language: () => languageRef.current, bill: () => latest.current.bill,
      send: (input, signal) => latest.current.send(input, signal), onChange: setSnapshot,
      onStatus: value => { liveActive = value.live; setLiveStatus(value); },
      onSignIn: () => latest.current.onSignIn(), onFallback: fallback,
    });
    return { player, loop, live, fallback, liveActive: () => liveActive };
  });
  const stop = useCallback(() => {
    ++epoch.current; stopDictation(); resources.live.end(); resources.loop.end(); setTypedSpeaking(false); setConsent(false);
  }, [resources, stopDictation]);
  useLayoutEffect(() => {
    if (!options.enabled) stop();
    return stop;
  }, [options.enabled, options.identity, stop]);
  useEffect(() => {
    const hidden = () => { if (document.visibilityState === 'hidden') stop(); };
    document.addEventListener('visibilitychange', hidden); window.addEventListener('twiggy:identity', stop);
    return () => { document.removeEventListener('visibilitychange', hidden); window.removeEventListener('twiggy:identity', stop); stop(); };
  }, [stop]);
  function begin() {
    if (!visible()) return;
    stop(); resources.player.unlock();
    if (liveAudioAvailable()) resources.live.start(); else resources.fallback();
  }
  function requestStart() {
    if (dictating) { stopDictation(); return; }
    // Unlock in the gesture, including the gesture which opens the note.
    resources.player.unlock();
    try { accepted.current ||= localStorage.getItem(consentKey) === 'accepted'; } catch {}
    if (accepted.current) begin(); else setConsent(true);
  }
  function prepareTyped() { stop(); resources.player.unlock(); return epoch.current; }
  function readReply(ticket: number) {
    if (!readAloud || ticket !== epoch.current || !visible()) return;
    setTypedSpeaking(true);
    void resources.player.play().catch(error => {
      if (ticket !== epoch.current) return;
      if (error instanceof ApiError && error.status === 401) latest.current.onSignIn();
      else setSnapshot(value => ({ ...value, message: error instanceof VoiceAudioError ? error.message : 'Voice is busy right now. You can still type.' }));
    }).finally(() => { if (ticket === epoch.current) setTypedSpeaking(false); });
  }
  return { ...snapshot, ...liveStatus, active: snapshot.state !== 'idle', canListen, canSpeak, consent, language, setLanguage, readAloud, dictating, typedSpeaking,
    setReadAloud(value: boolean) { setReadAloud(value); if (!value) stop(); },
    requestStart, accept() { accepted.current = true; remember('accepted'); begin(); }, decline() { remember('not-now'); setConsent(false); },
    stop, tap() { resources.player.unlock(); (resources.liveActive() ? resources.live : resources.loop).tap(); },
    turn(input: Turn) { (resources.liveActive() ? resources.live : resources.loop).turn(input); }, prepareTyped, readReply,
  };
}
