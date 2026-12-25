import { ApiError } from './chat-client';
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
export type Transcription = { text: string; confident: boolean };
export async function transcribe(audio: Blob, language: string, signal: AbortSignal): Promise<Transcription> {
  const response = await fetch(`/api/voice/transcribe?language=${encodeURIComponent(language)}`, {
    method: 'POST', body: audio, signal, headers: { 'Content-Type': audio.type.split(';')[0] },
  });
  if (!response.ok) throw new ApiError('Voice is unavailable.', response.status);
  const result: { text: string; confident?: unknown } = await response.json();
  return { text: result.text, confident: result.confident === true };
}
