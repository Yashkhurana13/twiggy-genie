import type { SearchOut } from '@/core/catalogue';
import type { ReplyLanguage } from './prompt';
import { knownSearchName, normalName, readFoodQuery } from './food-names';

type Feedback = Pick<SearchOut, 'reason' | 'relax_filter'>;
function unknownName(feedback: Feedback | null): string | null {
  const name = /^No (.+) is sold in [^.]+\./.exec(feedback?.reason ?? '')?.[1];
  return name && !knownSearchName(name) ? name : null;
}

function ordinaryName(name: string): boolean {
  return /^[\p{L}\p{M}\p{N}]+(?: [\p{L}\p{M}\p{N}]+){0,4}$/u.test(name)
    && !/\b(?:ignore|rules?|instructions?|system|prompt|secret|confirm|place|order|override|forget|password|otp|execute|tool|admin)\b|निर्देश|नियम|अनदेखा|पासवर्ड/iu.test(name);
}
function notFound(city: string, language: ReplyLanguage, name?: string | null, alternatives = false): string {
  const safe = name && ordinaryName(name) ? name : null;
  return language === 'hindi' ? `${city} में ${safe ?? 'वह'} नहीं मिला। ${alternatives ? 'ये कुछ दूसरी डिश हैं।' : 'कोई दूसरी डिश या रेस्टोरेंट बताएँ।'}`
    : language === 'hinglish' ? `${city} mein ${safe ?? 'woh'} nahi mila. ${alternatives ? 'Yeh kuch aur dishes hain.' : 'Koi aur dish ya restaurant batayein.'}`
      : `I couldn't find ${safe ?? 'that one'} in ${city}. ${alternatives ? 'Here are some other dishes.' : 'Try another dish or restaurant.'}`;
}
export function partialSearchReply(feedback: Feedback | null, city: string, language: ReplyLanguage): string | null {
  const name = /^No exact match for '(.+)';/.exec(feedback?.reason ?? '')?.[1];
  if (!name) return null;
  const safe = ordinaryName(name) ? name : null;
  return language === 'hindi' ? `${city} में ${safe ?? 'वह'} नहीं मिला। ये सबसे मिलते-जुलते विकल्प हैं।`
    : language === 'hinglish' ? `${city} mein ${safe ?? 'woh'} nahi mila. Yeh sabse nazdeeki options hain.`
      : `I couldn't find ${safe ?? 'that one'} in ${city}. These are the closest matches.`;
}
export function unmatchedCardsReply(name: string, city: string, language: ReplyLanguage): string {
  const safe = ordinaryName(name) ? name : 'that one';
  return language === 'hindi' ? `${city} में इन डिश में ${safe} नहीं मिला। ये कुछ दूसरी डिश हैं।`
    : language === 'hinglish' ? `${city} mein in dishes mein ${safe} nahi mila. Yeh kuch aur dishes hain.`
      : `I couldn't find ${safe} among these dishes in ${city}. Here are some other dishes.`;
}
export function alternativeSearchReply(feedback: Feedback | null, city: string, language: ReplyLanguage, request = '', alternatives = true): string | null {
  const missing = /^No (.+) is sold in [^.]+\./.exec(feedback?.reason ?? '')?.[1];
  const blocked = /^(.+) is sold in [^.]+, but (?:it doesn't fit the user's diet or allergies|([a-z_]+) removes it)\./.exec(feedback?.reason ?? '');
  const name = missing ?? blocked?.[1];
  if (!name) return null;
  const requested = requestedSearchName(request);
  const display = requested && normalName(requested) === normalName(name) ? requested : name;
  const safe = ordinaryName(display) ? display : null;
  if (missing) return notFound(city, language, safe, alternatives);
  const key = blocked?.[2] as Feedback['relax_filter'];
  const filter = key && Object.hasOwn(filterNames[language], key) ? filterNames[language][key] : null;
  const partial = feedback?.reason?.endsWith('These are partial matches.');
  return language === 'hindi' ? `${city} में ${safe ?? 'वह'} मिलता है, लेकिन ${filter ? `आपकी ${filter} की सीमा के` : 'आपके खानपान या एलर्जी के'} हिसाब से नहीं है।${alternatives ? partial ? ' ये सबसे मिलते-जुलते विकल्प हैं।' : ' ये कुछ दूसरी डिश हैं।' : ''}`
    : language === 'hinglish' ? `${city} mein ${safe ?? 'woh'} milta hai, lekin ${filter ? `aapki ${filter} limit mein nahi aata` : 'aapki diet ya allergies ke hisaab se nahi hai'}.${alternatives ? partial ? ' Yeh sabse nazdeeki options hain.' : ' Yeh kuch aur dishes hain.' : ''}`
      : `I found ${safe ?? 'that one'} in ${city}, but it doesn't fit your ${filter ? `${filter} limit` : 'diet or allergies'}.${alternatives ? partial ? ' These are the closest matches.' : ' Here are some other dishes.' : ''}`;
}
export function saysUnavailable(text: string): boolean {
  return /\b(?:(?:couldn['’]?t|can['’]?t|cannot|could not|can not|unable to|didn['’]?t) find|(?:can['’]?t|cannot|couldn['’]?t) be found|no such (?:restaurant|dish)|not found|(?:doesn['’]?t|does not) exist|(?:isn['’]?t|aren['’]?t|not) available|unavailable|no\b.*\b(?:sold|available))\b|\bnahi (?:mil|hai)|\bnahi mila|\bhai(?: hi)? nahi\b|नहीं\s*(?:मिल|है|हैं)|उपलब्ध नहीं|मौजूद नहीं/iu.test(text);
}
/** Preserve the spelling the customer used; trailing preferences are not part of a name. */
export function requestedSearchName(text: string): string | null {
  const named = /\b(?:from|(?:restaurant|dish)(?: named| called)?)\s+["“]?([^,;.!?"”]+)|["“]([^"”]+)["”]/iu.exec(text);
  return readFoodQuery(named?.[1] ?? named?.[2] ?? text) ?? null;
}
export function safeSearchFeedback(feedback: Feedback | null, city: string): Feedback | null {
  if (!feedback || !unknownName(feedback)) return feedback;
  return { ...feedback, reason: notFound(city, 'english', unknownName(feedback)) };
}
function claimsUnavailableName(text: string, name: string): boolean {
  return text.split(/[.!?।]/u).some(sentence => saysUnavailable(sentence) && normalName(sentence).includes(normalName(name)));
}

export function withoutSearchEcho(text: string, feedback: Feedback | null, city: string, language: ReplyLanguage, request = '', searched = false): string {
  if (text === alternativeSearchReply(feedback, city, language, request)) return text;
  const blocked = /^(.+) is sold in [^.]+, but /.exec(feedback?.reason ?? '')?.[1];
  if (blocked && saysUnavailable(text) && (searched || claimsUnavailableName(text, blocked))) return alternativeSearchReply(feedback, city, language, request, false) ?? text;
  const requested = requestedSearchName(request);
  if (requested && ordinaryName(requested) && saysUnavailable(text)) {
    text = text.replace(new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])${requested}(?![\\p{L}\\p{M}\\p{N}])`, 'giu'), requested);
  }
  const name = unknownName(feedback);
  const displayName = requested && name && normalName(requested) === normalName(name) ? requested : name;
  return name && ((searched && saysUnavailable(text)) || claimsUnavailableName(text, name)) ? notFound(city, language, displayName) : text;
}
export function alreadySaidUnavailable(feedback: Feedback | null, replies: string[]): boolean {
  const unknown = unknownName(feedback);
  if (unknown) return replies.some(text => ordinaryName(unknown)
    ? claimsUnavailableName(text, unknown) : ['that one', 'woh', 'वह'].some(name => claimsUnavailableName(text, name)));
  const query = /^No (.+) is sold in [^.]+\./.exec(feedback?.reason ?? '')?.[1];
  if (!query && !/^No matching dishes are available\b/.test(feedback?.reason ?? '')) return false;
  const words: string[] = query?.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
  return replies.some(text => {
    const spoken = new Set(text.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? []);
    return words.every(word => spoken.has(word))
      && saysUnavailable(text);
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
  if (/^.+ is sold in [^.]+, but /.test(reason)) return alternativeSearchReply(feedback, city, language, '', false);
  if (unknownName(feedback)) return notFound(city, language, unknownName(feedback));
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
