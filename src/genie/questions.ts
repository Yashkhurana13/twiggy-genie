import type { CartOut } from '@/core/schemas';
import type { Turn } from '@/lib/chat-client';
import { readQuestionAnswer } from './question-answer';
import type { SavedDish } from './conversation';
import type { TurnTools } from './local-tools';
import type { ReplyLanguage } from './prompt';

type QuestionText = { question: string; choices: string[]; reasked?: boolean };
export type PendingQuestion = QuestionText & (
  | { kind: 'replace-cart'; dish: SavedDish; quantity: number; cartSignature: string }
  | { kind: 'cancel-order'; orderId: string }
);
const copy = {
  english: { replace: (from: string, to: string) => `Your cart has items from ${from}. Replace them with ${to}?`, cancel: 'Cancel this order?', replaceChoices: ['Yes, replace them', 'No, keep my cart'], cancelChoices: ['Yes, cancel it', 'No, keep the order'], keptCart: 'Kept your cart. Tell me what you’d like next.', keptOrder: 'Kept your order. You can track it below.', cancelled: 'Your order is cancelled.' },
  hinglish: { replace: (from: string, to: string) => `Cart mein ${from} ke items hain. Unki jagah ${to} ka yeh dish lein?`, cancel: 'Yeh order rok dein?', replaceChoices: ['Haan, badal do', 'Nahi, cart rakho'], cancelChoices: ['Haan, order rok do', 'Nahi, order rakho'], keptCart: 'Cart waise hi rakha hai. Aage kya chahiye?', keptOrder: 'Order waise hi rakha hai. Neeche track karein.', cancelled: 'Aapka order cancel ho gaya.' },
  hindi: { replace: (from: string, to: string) => `कार्ट में ${from} के आइटम हैं। उनकी जगह ${to} की यह डिश लें?`, cancel: 'यह ऑर्डर रद्द करें?', replaceChoices: ['हाँ, बदल दें', 'नहीं, कार्ट रखें'], cancelChoices: ['हाँ, ऑर्डर रद्द करें', 'नहीं, ऑर्डर रखें'], keptCart: 'कार्ट पहले जैसा रखा है। बताइए अब क्या चाहिए।', keptOrder: 'ऑर्डर पहले जैसा रखा है। नीचे स्थिति देखें।', cancelled: 'आपका ऑर्डर रद्द हो गया।' },
};
export function cartSignature(cart: CartOut): string {
  return JSON.stringify([cart.restaurant?.id, cart.total, cart.items.map(item => [item.dish.id, item.quantity])]);
}
export function replacementQuestion(dish: SavedDish, quantity: number, cart: CartOut, language: ReplyLanguage): PendingQuestion {
  const text = copy[language];
  return { kind: 'replace-cart', dish, quantity, cartSignature: cartSignature(cart), question: text.replace(cart.restaurant!.name, dish.restaurant.name), choices: text.replaceChoices };
}
export function cancellationQuestion(orderId: string, language: ReplyLanguage): PendingQuestion {
  return { kind: 'cancel-order', orderId, question: copy[language].cancel, choices: copy[language].cancelChoices };
}
export function sameDecision(left: PendingQuestion, right: PendingQuestion): boolean {
  return left.kind === 'replace-cart' && right.kind === 'replace-cart' ? left.dish.dish.id === right.dish.dish.id
    : left.kind === 'cancel-order' && right.kind === 'cancel-order' && left.orderId === right.orderId;
}
export function keptDecision(pending: PendingQuestion, language: ReplyLanguage): string {
  return pending.kind === 'replace-cart' ? copy[language].keptCart : copy[language].keptOrder;
}
export function repeatQuestion(pending: PendingQuestion, language: ReplyLanguage, changed: boolean): PendingQuestion {
  const replace = pending.kind === 'replace-cart' ? {
    english: `Should I replace your cart with ${pending.dish.dish.name} from ${pending.dish.restaurant.name}? Please choose below.`,
    hinglish: `${pending.dish.restaurant.name} se ${pending.dish.dish.name} lene ke liye cart badal doon? Neeche chunein.`,
    hindi: `${pending.dish.restaurant.name} से ${pending.dish.dish.name} लेने के लिए कार्ट बदल दूँ? नीचे चुनें।`,
  } : null;
  const cancel = { english: 'Should I cancel your current order? Please choose below.', hinglish: 'Aapka order rok doon? Neeche chunein.', hindi: 'आपका ऑर्डर रद्द कर दूँ? नीचे चुनें।' };
  const notice = { english: 'Your cart changed. ', hinglish: 'Cart badal gaya hai. ', hindi: 'कार्ट बदल गया है। ' };
  return { ...pending, reasked: true, question: (changed ? notice[language] : '') + (replace ?? cancel)[language] };
}

/** Only a new user turn can resolve these decisions; no model tool exposes this function. */
export async function answerQuestion(tools: TurnTools, input: Turn): Promise<boolean> {
  const pending = tools.state.pendingQuestion;
  if (!pending) return false;
  if (input.action) {
    tools.say({ english: 'Please choose one of the answers above.', hinglish: 'Upar diye jawab mein se ek chunein.', hindi: 'ऊपर दिए जवाबों में से एक चुनें।' }[tools.state.language]);
    return true;
  }
  tools.state.pendingQuestion = null;
  if (input.choose_dish_id) return false;
  const value = (input.text ?? '').normalize('NFKC').trim().toLowerCase();
  const choice = pending.choices.findIndex(choice => choice.normalize('NFKC').toLowerCase() === value);
  const answer = choice === 0 ? 'yes' : choice === 1 ? 'no' : readQuestionAnswer(input.text ?? '', pending, tools.state.latestOrder);
  if (answer === 'other') {
    if (pending.reasked) tools.keepDecision(pending);
    return false;
  }
  const text = copy[tools.state.language];
  if (answer === 'no') { tools.say(pending.kind === 'replace-cart' ? text.keptCart : text.keptOrder); return true; }
  if (pending.kind === 'cancel-order') {
    await tools.cancelConfirmed(pending.orderId); tools.say(text.cancelled); return true;
  }
  await tools.call('view_cart', {});
  if (tools.cart.items.length && cartSignature(tools.cart) !== pending.cartSignature) {
    if (tools.cart.restaurant?.id === pending.dish.restaurant.id) { await tools.preview(); tools.confirm(); }
    else tools.decision(replacementQuestion(pending.dish, pending.quantity, tools.cart, tools.state.language));
    return true;
  }
  await tools.replaceCart(pending.dish.dish.id, pending.quantity);
  if (!tools.ended) { await tools.preview(); tools.confirm(); }
  return true;
}
