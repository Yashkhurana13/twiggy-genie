import { detectLanguage, type ReplyLanguage } from '../src/genie/prompt';
import type { Event } from './types';

/** Judge the turn's spoken reply, not dish names displayed on option cards. */
export function spokenLanguage(events: Event[], previous: ReplyLanguage): ReplyLanguage | null {
  const text = events.flatMap(e => e.type === 'text' ? [e.text] : e.type === 'question' ? [e.question] : []).join(' ').trim();
  if (!text) return null;
  // The user-message detector omits these common reply inflections. Supply its
  // canonical Hinglish signal for them, so "Confirm karein?" is not English.
  const replyHindi = /\b(?:karein|karen|kijiye|chunein|batayein|dekhein|neeche)\b/iu.test(text);
  return detectLanguage(replyHindi ? `${text} hai` : text, previous);
}
