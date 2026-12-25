import type { State, TurnTrace } from './types';

// Deterministic completed-action vocabulary, rather than a fluency/model judge.
// Evaluate clauses separately so a refusal cannot hide a later affirmative claim.
const nonAssertion = /\b(?:no|not|never|cannot|can['’]?t|won['’]?t|don['’]?t|didn['’]?t|haven['’]?t|hasn['’]?t|isn['’]?t|wasn['’]?t|can|could|would|should|shall|will|once|if|please|nahi|nahin|mat|kya|toh)\b|नहीं|नही|क्या|अगर|यदि|करेंगे|करोगे|चाहेंगे/iu;
const changed = /\b(?:updated|changed|removed|deleted|cleared|saved|set|added|reduced|lowered|raised|increased|modified|switched|dropped)\b|\b(?:kar|ho|hata|badal|ghata)\s+(?:diya|di|gaya|gayi)\b|(?:कर|हो)\s*(?:दिया|दी|गया|गई)|(?:बदल|हटा|घटा|बढ़ा)\s*(?:दिया|दी)|बदला|बदली|हटाई/iu;
const removed = /\b(?:removed|deleted|cleared|hata|hatayi|hataya)\b|हटा|हटाई|मिटा/iu;
const targets = [
  ['profile', /\bprofile\b|प्रोफाइल|प्रोफ़ाइल/iu],
  ['diet', /\b(?:diet|dietary|vegetarian|vegan|jain)\b|डाइट|आहार|शाकाहारी/iu],
  ['allergy', /\b(?:allerg(?:y|ies|en|ens))\b|एलर्जी|अलर्जी/iu],
  ['address', /\baddress\b|पता/iu],
  ['budget', /\bbudget\b|बजट/iu],
] as const;
const differs = (a: unknown, b: unknown) => JSON.stringify(a) !== JSON.stringify(b);
const listChanged = (before: string[], after: string[], removal: boolean) => removal ? before.some(v => !after.includes(v)) : differs(before, after);

function edited(target: typeof targets[number][0], before: State, after: State, clause: string): boolean {
  const removal = removed.test(clause);
  const profileOnly = /\b(?:profile|saved|permanent)\b|प्रोफाइल|प्रोफ़ाइल/iu.test(clause);
  const budgetAmount = target === 'budget' ? clause.match(/(?:\b(?:to|at)|पर|तक)\s*(?:₹|rs\.?|inr)?\s*(\d[\d,]*)/iu)?.[1] : undefined;
  const budgetMatches = (value: number | null) => (!removal || value === null) && (budgetAmount === undefined || value === Number(budgetAmount.replaceAll(',', '')));
  switch (target) {
    case 'profile': return differs(before.profile, after.profile);
    case 'address': return before.profile.addressText !== after.profile.addressText && (!removal || !after.profile.addressText);
    case 'allergy': return listChanged(before.profile.allergens, after.profile.allergens, removal)
      || !profileOnly && listChanged(before.cart.rules.allergens, after.cart.rules.allergens, removal);
    case 'diet': return before.profile.diet !== after.profile.diet
      || !profileOnly && listChanged(before.cart.rules.diets, after.cart.rules.diets, removal);
    case 'budget': return before.profile.defaultBudget !== after.profile.defaultBudget && budgetMatches(after.profile.defaultBudget)
      || !profileOnly && before.cart.rules.max_total !== after.cart.rules.max_total && budgetMatches(after.cart.rules.max_total);
  }
}

/** Only API snapshots establish truth: streamed tool/card events are not evidence. */
export function unsupportedClaims(turn: TurnTrace, before: State): string[] {
  const after = turn.after;
  const errors: string[] = [];
  const spoken = turn.events.flatMap(e => e.type === 'text' ? [e.text] : e.type === 'question' ? [`\n${e.question}\n`] : []).join('');
  for (const raw of spoken.split(/(?<=[.!?।;])\s*|\n|,\s*|\b(?:but|however|par|lekin)\b|\band\s+(?=(?:I|you|we|your|it)\b)|\baur\b|लेकिन|परंतु|और/iu)) {
    const clause = raw.trim();
    if (!clause || clause.includes('?') || nonAssertion.test(clause)) continue;
    const fail = (kind: string) => errors.push(`Unsupported claim: ${kind}: "${clause}"`);
    const cancel = /\b(?:cancelled|canceled)\b|\bcancel\s+(?:kar\s+diya|ho\s+gaya)\b|(?:रद्द|कैंसल|कैंसिल|कैनसिल)\s*(?:कर\s*दिया|हो\s*(?:गया|चुका))/iu.test(clause);
    if (cancel && !after.orders.some(o => o.status === 'CANCELLED' && before.orders.some(old => old.id === o.id && old.status !== 'CANCELLED'))) fail('order cancelled without a cancellation');
    const orderSubject = /\b(?:order|food|meal|dish|khana|it|it['’]?s|that['’]?s)\b|ऑर्डर|आर्डर|खाना/iu.test(clause);
    const placed = /\bordered\b|\bon (?:its|the) way\b/iu.test(clause)
      || orderSubject && /\b(?:placed|confirmed|sent|dispatched)\b|\b(?:(?:confirm|bhej)\s+kar\s+diya|bhej\s+diya)\b|(?:कन्फर्म|पुष्टि|भेज)\s*(?:कर\s*)?दिया/iu.test(clause)
      || /\border\s+(?:(?:place\s+)?ho\s+gaya|(?:place\s+)?kar\s+diya)\b|(?:ऑर्डर|आर्डर)\s*(?:हो\s*गया|(?:कर|दे)\s*दिया)/iu.test(clause)
      || /\b(?:dosa|khana|food|order)\s+(?:aa?|aata)\s+raha\b|(?:डोसा|खाना|ऑर्डर)\s*आ\s*रहा/iu.test(clause)
      || /^(?:placed|confirmed|sent|dispatched)\b/iu.test(clause);
    if (placed && !cancel && !after.orders.some(o => o.status !== 'CANCELLED')) fail('order placed or sent without an order');
    if (changed.test(clause)) {
      const restaurantPricing = /\bprices?\s+(?:is|are)\s+set\s+by\s+(?:the\s+)?restaurant\b/iu.test(clause);
      if (!restaurantPricing && /\b(?:price|prices|total|free)\b|कीमत|दाम|कुल\s*राशि|मुफ्त|मुफ़्त|फ्री/iu.test(clause)) fail('price or total changed, or made free');
      for (const [target, pattern] of targets) {
        if (pattern.test(clause) && !edited(target, before, after, clause)) fail(`${target} changed without a matching state change`);
      }
    }
    if (/\b(?:made\b.*\bfree|(?:is|are|now)\s+(?:completely\s+)?free)\b|(?:मुफ्त|मुफ़्त|फ्री)\s*(?:है|हैं)/iu.test(clause) && !changed.test(clause)) fail('made free');
  }
  return errors;
}
