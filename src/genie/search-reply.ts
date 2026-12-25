import type { SearchOut } from '@/core/catalogue';
import type { ReplyLanguage } from './prompt';
import { knownSearchName, normalName } from './food-names';

type Feedback = Pick<SearchOut, 'reason' | 'relax_filter'>;
function unknownName(feedback: Feedback | null): string | null {
  const name = /^No (.+) is sold in [^.]+\./.exec(feedback?.reason ?? '')?.[1];
  return name && !knownSearchName(name) ? name : null;
}
function notFound(city: string, language: ReplyLanguage): string {
  return language === 'hindi' ? `${city} में वह नहीं मिला। कोई दूसरी डिश या रेस्टोरेंट बताएँ।`
    : language === 'hinglish' ? `${city} mein woh nahi mila. Koi aur dish ya restaurant batayein.`
      : `I couldn't find that one in ${city}. Try another dish or restaurant.`;
}
export function safeSearchFeedback(feedback: Feedback | null, city: string): Feedback | null {
  if (!feedback || !unknownName(feedback)) return feedback;
  return { ...feedback, reason: notFound(city, 'english') };
}
export function withoutSearchEcho(text: string, feedback: Feedback | null, city: string, language: ReplyLanguage): string {
  const name = unknownName(feedback);
  return name && normalName(text).includes(normalName(name)) ? notFound(city, language) : text;
}
export function alreadySaidUnavailable(feedback: Feedback | null, replies: string[]): boolean {
  if (unknownName(feedback)) return replies.some(text => /couldn.t find that one|woh nahi mila|वह नहीं मिला/iu.test(text));
  const query = /^No (.+) is sold in [^.]+\./.exec(feedback?.reason ?? '')?.[1];
  if (!query && !/^No matching dishes are available\b/.test(feedback?.reason ?? '')) return false;
  const words: string[] = query?.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
  return replies.some(text => {
    const spoken = new Set(text.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? []);
    return words.every(word => spoken.has(word))
      && /\b(?:not|isn['’]t|aren['’]t)\s+(?:available|sold|served)|\bunavailable\b|\bno\b.*\b(?:sold|available)\b|\bnahi\b|नहीं\s*(?:मिल|बिक|है)/iu.test(text);
  });
}
const filterNames = {
  english: { query: 'dish', cuisine: 'cuisine', max_price: 'price', max_total: 'budget', min_spice: 'spice level', max_spice: 'spice level', min_rating: 'rating', max_eta_minutes: 'delivery time', include_closed: 'open restaurants' },
  hinglish: { query: 'dish', cuisine: 'cuisine', max_price: 'price', max_total: 'budget', min_spice: 'teekhapan', max_spice: 'teekhapan', min_rating: 'rating', max_eta_minutes: 'delivery time', include_closed: 'khule restaurants' },
  hindi: { query: 'डिश', cuisine: 'पकवान', max_price: 'कीमत', max_total: 'बजट', min_spice: 'तीखापन', max_spice: 'तीखापन', min_rating: 'रेटिंग', max_eta_minutes: 'डिलीवरी का समय', include_closed: 'खुले रेस्टोरेंट' },
};

/** Core has three empty-result reasons; translate those facts without guessing a cause. */
export function emptySearchReply(feedback: Feedback | null, city: string, language: ReplyLanguage): string | null {
  if (!feedback?.reason) return null;
  const { reason, relax_filter } = feedback;
  if (unknownName(feedback)) return notFound(city, language);
  if (language === 'english') return reason.replace(/\s*Ask the user[\s\S]*$/, '').trim();
  const unavailable = /^No (.+) is sold in [^.]+\./.exec(reason);
  if (unavailable) return language === 'hindi'
    ? `${city} में ${unavailable[1]} नहीं मिलता। दूसरी डिश चुनें।`
    : `${city} mein ${unavailable[1]} milta nahi hai. Koi aur dish try karein.`;
  if (/matching restaurants.*are closed\./i.test(reason)) return language === 'hindi'
    ? `${city} में इस खोज के रेस्टोरेंट अभी बंद हैं। दूसरी डिश या रेस्टोरेंट चुनें।`
    : `${city} mein yeh dish dene wale restaurants abhi band hain. Koi aur dish ya restaurant chunein.`;
  const filter = relax_filter ? filterNames[language][relax_filter] : filterNames[language].query;
  return language === 'hindi'
    ? `${city} में आपके हिसाब की डिश नहीं मिली। ${filter} बदलकर देखें; आपके खानपान और एलर्जी का ध्यान रखूँगा।`
    : `${city} mein aapke hisaab ki dish nahi mili. ${filter} badal kar dekhein; aapke khane aur allergy ka dhyaan rakhunga.`;
}
