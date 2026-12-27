import { useEffect, useRef, type CSSProperties } from 'react';
import type { VoiceSnapshot } from '@/lib/voice-loop';
import { Button } from './ui';
import { Icon } from './icons';
import styles from './voice-bar.module.css';
export function VoiceNote({ onStart, onDecline }: { onStart(): void; onDecline(): void }) {
  return <section className={styles.note} aria-label="Talk to Genie">
    <p>Talk to Genie in real time. Your voice goes to Google, with Groq as a backup, and may be used to improve their services. Twiggy doesn&apos;t save recordings.</p>
    <p>Genie saves a short text summary of chats, which you can delete in Account; no recordings are saved.</p>
    <div><Button variant="genie" onClick={onStart}>Start</Button><Button variant="text" onClick={onDecline}>Not now</Button></div>
  </section>;
}
export default function VoiceBar({ state, level, heard, live = false, connecting = false, muted = false, onTap, onEnd }: Pick<VoiceSnapshot, 'state' | 'level' | 'heard'> & { live?: boolean; connecting?: boolean; muted?: boolean; onTap(): void; onEnd(): void }) {
  const main = useRef<HTMLButtonElement>(null);
  useEffect(() => { main.current?.focus({ preventScroll: true }); }, [connecting]);
  const status = connecting ? 'Connecting…' : state === 'listening' ? (live ? (muted ? 'Microphone is off' : 'Listening… just talk') : 'Listening…') : state === 'thinking' ? 'Thinking…' : live ? 'Genie is speaking. Talk to interrupt.' : 'Genie is speaking. Tap to talk.';
  const label = connecting ? 'Connecting microphone' : state === 'listening' ? (live ? (muted ? 'Unmute microphone' : 'Mute microphone') : 'Finish sentence') : state === 'thinking' ? 'Waiting for Genie' : 'Talk to Genie';
  return <div className={styles.bar} role="group" aria-label="Voice conversation">
    <button ref={main} type="button" className={styles.main} aria-label={label} disabled={connecting || state === 'thinking'} onClick={onTap}>
      <Icon name="mic" /><span className={styles.level} aria-hidden="true" style={{ '--voice-level': state === 'listening' ? Math.max(0, Math.min(1, level)) : 0 } as CSSProperties}><i /><i /><i /></span>
    </button>
    <p className={styles.status} role="status" aria-label="Voice status" aria-live="polite" aria-atomic="true">{status}</p>
    <Button variant="secondary" onClick={onEnd}>End</Button>
    {heard && <p className={styles.heard}>Heard: “{heard}”</p>}
  </div>;
}
