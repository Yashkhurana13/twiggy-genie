import type { SearchOut } from '@/core/catalogue';
import type { ReplyLanguage } from './prompt';

type Feedback = Pick<SearchOut, 'reason' | 'relax_filter'>;
const filterNames = {
  english: { query: 'dish', cuisine: 'cuisine', max_price: 'price', max_total: 'budget', min_spice: 'spice level', max_spice: 'spice level', min_rating: 'rating', max_eta_minutes: 'delivery time', include_closed: 'open restaurants' },
  hinglish: { query: 'dish', cuisine: 'cuisine', max_price: 'price', max_total: 'budget', min_spice: 'teekhapan', max_spice: 'teekhapan', min_rating: 'rating', max_eta_minutes: 'delivery time', include_closed: 'khule restaurants' },
  hindi: { query: 'डिश', cuisine: 'पकवान', max_price: 'कीमत', max_total: 'बजट', min_spice: 'तीखापन', max_spice: 'तीखापन', min_rating: 'रेटिंग', max_eta_minutes: 'डिलीवरी का समय', include_closed: 'खुले रेस्टोरेंट' },
};

/** Core has three empty-result reasons; translate those facts without guessing a cause. */
export function emptySearchReply(feedback: Feedback | null, city: string, language: ReplyLanguage): string | null {
  if (!feedback?.reason) return null;
  const { reason, relax_filter } = feedback;
  if (language === 'english') return reason.replace(/\s*Ask the user[\s\S]*$/, '').trim();
  const unavailable = /^No (.+) is sold in [^.]+\./.exec(reason);
  if (unavailable) return language === 'hindi'
    ? `${city} में ${unavailable[1]} नहीं मिलता। दूसरी डिश चुनें।`
    : `${city} mein ${unavailable[1]} milta nahi hai. Koi aur dish try karein.`;
  if (/matching restaurants.*are closed\./i.test(reason)) return language === 'hindi'
    ? `${city} में इस खोज के रेस्टोरेंट अभी बंद हैं। दूसरी डिश या रेस्टोरेंट चुनें।`
    : `${city} ke matching restaurants abhi band hain. Koi aur dish ya restaurant chunein.`;
  const filter = relax_filter ? filterNames[language][relax_filter] : filterNames[language].query;
  return language === 'hindi'
    ? `${city} में इन शर्तों पर डिश नहीं मिली। ${filter} बदलकर देखें; खाने और एलर्जी के नियम बने रहेंगे।`
    : `${city} mein in filters se dish nahi mili. ${filter} badal kar dekhein; diet aur allergy ke rules wahi rahenge.`;
}
