export type Recognition = {
  lang: string; interimResults: boolean; continuous: boolean;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void; abort(): void;
};
type VoiceWindow = Window & { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition };
export function recognitionAvailable(): boolean {
  return typeof window !== 'undefined' && Boolean((window as VoiceWindow).SpeechRecognition ?? (window as VoiceWindow).webkitSpeechRecognition);
}
export function createRecognition(lang: string): Recognition | null {
  const Constructor = (window as VoiceWindow).SpeechRecognition ?? (window as VoiceWindow).webkitSpeechRecognition;
  if (!Constructor) return null;
  const recognition = new Constructor();
  recognition.lang = lang;
  recognition.interimResults = false;
  recognition.continuous = false;
  return recognition;
}
export function speechAvailable(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window && 'SpeechSynthesisUtterance' in window;
}
export function stopSpeech() {
  if (speechAvailable()) window.speechSynthesis.cancel();
}
export function speak(text: string, lang: string, before: () => void, after: () => void) {
  if (!speechAvailable()) return;
  // Stop listening before speech is queued, not after the audio starts.
  before();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = lang;
  utterance.onend = after;
  utterance.onerror = after;
  window.speechSynthesis.speak(utterance);
}
