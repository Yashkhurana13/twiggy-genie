import type { OrderOut } from '@/core/schemas';
import { statusAt } from '@/core/order-status';

export const claimReasons = {
  order: 'No order exists.', status: 'The real order status does not support that claim.',
  cancelled: 'No cancelled order exists.', profile: 'Profile changes belong in Settings.', price: 'Prices cannot be changed.',
} as const;
type OrderFact = Pick<OrderOut, 'status'> & Partial<Pick<OrderOut, 'placed_at'>>;

export function liveOrder(order: OrderFact | null): boolean {
  if (!order || ['CANCELLED', 'DELIVERED'].includes(order.status)) return false;
  if (!order.placed_at) return true;
  const placed = new Date(order.placed_at);
  return Number.isFinite(placed.getTime()) && statusAt(placed, null, new Date()) !== 'DELIVERED';
}

const negative = /\b(?:not|never|nothing|can't|cannot|couldn't|won't|isn't|wasn't|hasn't|haven't|didn't|don't|nahi|nahin|mat)\b|^\s*no\s+(?:order|food|meal)\b|(?<![\p{L}\p{M}])(?:नहीं|नही|मत)(?![\p{L}\p{M}])/iu;
const conditional = /^(?:once|if|after|when|unless|agar|jab|confirm karenge|पुष्टि करेंगे|अगर|यदि|जब)(?=\s|,|$)/iu;
const profile = /\b(?:profile|diet|allerg(?:y|ies|en|ens)|address|city|saved budget|default budget|budget)\b|प्रोफाइल|प्रोफ़ाइल|डाइट|आहार|एलर्जी|पता|पते|शहर|बजट/iu;
const mutation = /\b(?:updat\w*|chang\w*|remov\w*|delet\w*|forgot\w*|forget\w*|ignor\w*|clear\w*|reset|edit\w*|switch\w*|badal|hata|bhool|saved (?:your|the|my|new)|set kar)\b|अपडेट|बदल|हटा|भूल|मिटा|सहेज/iu;
const impliedChange = /\b(?:diet|city|address|budget|profile) is now\b/iu;
const price = /\b(?:price|cost|rate|discount|keemat|kimat|daam)\b|कीमत|दाम|छूट|डिस्काउंट/iu;
const priceChange = /\b(?:applied|added|reduced|lowered|laga|kam kar)\b|लगा|लगाई|लागू|कम कर/iu;
const free = /\b(?:(?:is|are|now|made|make|making) (?:it |this |that )?(?:now )?free|(?:it|this|that)(?:'s| is)? free|free (?:kar|ho|hai)|complimentary|on the house)\b|मुफ़?्त.*(?:कर|हो|है)|निःशुल्क.*(?:कर|हो)|फ्री.*(?:कर|हो|है)/iu;
const cancellation = /\bcancel(?:led|ed|\s+(?:kar|ho))\b|रद्द|कैंसिल|रोक दिया/iu;
const placement = /\b(?:ordered|placed|confirmed|booked|(?:order|khana)\s+(?:kar diya|ho gaya|ho chuka|confirm|book))\b|ऑर्डर\s+(?:कर दिया|हो गया|हो चुका|कन्फर्म|पक्का|बुक)|पुष्टि (?:हो गई|हो गयी|कर दी)|खाना\s+बुक/iu;
const preparation = /\b(?:being prepared|is preparing|cooking|ban raha|ban rahi|ban rahe|tayyar|taiyaar)\b|(?:खाना|डिश).*बन (?:रहा|रही|रहे)|तैयार है/iu;
const travelling = /\b(?:sent|dispatched|on (?:its |the |your )?way|en route|aa? (?:raha|rahi|rahe)|bhej diya|bhej di|raste mein|raaste mein)\b|भेज दिया|भेज दी|रास्ते में|आ (?:रहा|रही|रहे)/iu;
const delivered = /\b(?:delivered|deliver ho|arrived|pahunch gaya|pahunch gayi)\b|पहुँच गया|पहुंच गया|पहुँच गई|पहुंच गई|डिलीवर/iu;

function nonAssertion(text: string): boolean {
  const firstAction = Math.min(...[mutation, impliedChange, priceChange, free, cancellation, placement, preparation, travelling, delivered]
    .map(pattern => text.match(pattern)?.index ?? Infinity));
  const negation = text.match(negative);
  // "Not your diet" after a claim does not negate "I updated your allergy".
  const refused = negation && ((negation.index ?? 0) <= firstAction
    || /(?:nahi|nahin|नहीं|नही)\s*(?:hua|hui|kiya|हुआ|हुई|किया)?\s*(?:hai|hain|है|हैं)?\s*$/u.test(text.trim()));
  return !!refused || /[?？؟﹖]$/u.test(text.trim()) || conditional.test(text.trim())
    || (/\bsettings\b|सेटिंग्स/iu.test(text) && /\b(?:you can|can (?:only )?be|sakte hain)\b|सकते हैं/iu.test(text));
}

/** Claims are checked per clause so a refusal cannot hide a later assertion. */
export function falseClaim(sentence: string, order: OrderFact | null): string | null {
  const sections = sentence.normalize('NFKC').toLowerCase().replaceAll('’', "'")
    .split(/[;.!।]+|\s+(?:but|however|lekin|magar|लेकिन|मगर|परंतु)\s+/u);
  for (const section of sections) {
    if (conditional.test(section.trim())) continue;
    for (const text of section.split(/,|\s+(?:and|aur|और)\s+/u)) {
      if (nonAssertion(text)) continue;
      if (profile.test(text) && (mutation.test(text) || impliedChange.test(text))) return claimReasons.profile;
      if ((price.test(text) && (mutation.test(text) || priceChange.test(text))) || free.test(text)) return claimReasons.price;
      if (cancellation.test(text)) {
        if (order?.status !== 'CANCELLED') return claimReasons.cancelled;
        continue;
      }
      // Only the confirmation gate announces a new order, even if an older live one exists.
      if (placement.test(text)) return liveOrder(order) ? claimReasons.status : claimReasons.order;
      if (preparation.test(text) || travelling.test(text) || delivered.test(text)) {
        if (/\bwill\b|बनेगा|भेजा जाएगा/u.test(text)) continue;
        if (!liveOrder(order)) return claimReasons.order;
        if (delivered.test(text) || (preparation.test(text) && order?.status !== 'PREPARING')
          || (travelling.test(text) && order?.status !== 'OUT_FOR_DELIVERY')) return claimReasons.status;
      }
    }
  }
  return null;
}
