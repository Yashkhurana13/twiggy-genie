import { AppError } from '@/core/errors';
import { OrderOut } from '@/core/schemas';
import type { GenieEvent } from './events';
import type { Turn } from '@/lib/chat-client';
import { readAnswer } from './confirm';
import { clearOrderRules, type Conversation } from './conversation';
import type { ReplyLanguage } from './prompt';

export type ConfirmationContext = {
  state: Conversation; language: ReplyLanguage;
  call: (name: string, args: Record<string, unknown>) => Promise<unknown>;
  renew: () => Promise<void>; emit: (event: GenieEvent) => void;
};
const lines = {
  english: { rejected: 'Preview cancelled. Tell me what you’d like to change.', again: 'This preview changed or expired. Please check the fresh preview and confirm again.', tap: 'Please tap the Confirm button for this second confirmation.', missing: 'There’s no waiting preview. Choose a dish to get one.', existing: 'You already have this order. You can track it below.' },
  hinglish: { rejected: 'Preview hata diya. Kya badalna hai?', again: 'Preview badal gaya ya expire ho gaya. Naya preview dekhkar phir confirm karein.', tap: 'Is doosre confirmation ke liye Confirm button tap karein.', missing: 'Abhi preview nahi hai. Pehle dish chunein.', existing: 'Yeh order pehle hi ho chuka hai. Neeche track kar sakte hain.' },
  hindi: { rejected: 'प्रीव्यू हटा दिया। बताइए क्या बदलना है।', again: 'प्रीव्यू बदल गया या समय खत्म हो गया। नया प्रीव्यू देखकर फिर पुष्टि करें।', tap: 'दूसरी पुष्टि के लिए Confirm बटन दबाएँ।', missing: 'अभी कोई प्रीव्यू नहीं है। पहले डिश चुनें।', existing: 'यह ऑर्डर पहले ही हो चुका है। नीचे स्थिति देख सकते हैं।' },
};

export async function confirmationGate(ctx: ConfirmationContext, input: Turn): Promise<boolean> {
  const { state, emit } = ctx;
  const text = lines[ctx.language];
  const say = (value: string) => emit({ type: 'text', text: value });
  const answer = input.action === 'confirm' ? 'yes' : input.action === 'reject' ? 'no' : readAnswer(input.text ?? '');
  const pending = state.pending;
  if (!pending) {
    if (answer === 'yes' && state.latestOrder && state.lastPlacedOrderId === state.latestOrder.id) {
      emit({ type: 'order', order: state.latestOrder }); say(text.existing); state.lastPlacedOrderId = state.latestOrder!.id; return true;
    }
    if (input.action) { say(text.missing); return true; }
    return false;
  }
  if (answer !== 'yes') {
    state.pending = null;
    if (answer === 'no') { say(text.rejected); return true; }
    return false;
  }
  const renew = async () => { state.pending = null; await ctx.renew(); if (state.pending) say(text.again); };
  if (Date.parse(pending.preview.expires_at) <= Date.now()) { await renew(); return true; }
  if (pending.preview.needs_acknowledgement && pending.stage === 'first') {
    pending.stage = 'second';
    const reasons = pending.preview.reasons.map((reason) => {
      if (ctx.language === 'hindi') return reason === 'ABOVE_2000' ? '₹2,000 से अधिक' : 'आपके तय बजट से अधिक';
      if (ctx.language === 'hinglish') return reason === 'ABOVE_2000' ? '₹2,000 se zyada' : 'aapke default budget se zyada';
      return reason === 'ABOVE_2000' ? 'above ₹2,000' : 'above your default budget';
    }).join(', ');
    emit({ type: 'preview', ...pending });
    say(ctx.language === 'hindi' ? `कुल ₹${pending.preview.total} है (${reasons})। पुष्टि के लिए बटन दबाएँ।`
      : ctx.language === 'hinglish' ? `Total ₹${pending.preview.total} hai (${reasons}). Confirm button tap karein.`
        : `The exact total is ₹${pending.preview.total} (${reasons}). Please confirm again using the button.`);
    return true;
  }
  if (pending.stage === 'second' && input.via === 'voice' && input.action !== 'confirm') {
    emit({ type: 'preview', ...pending }); say(text.tap); return true;
  }
  const previousOrder = state.latestOrder?.id;
  const started = Date.now();
  try {
    const order = OrderOut.parse(await ctx.call('place_order', {
      confirmation_id: pending.preview.confirmation_id,
      ...(pending.preview.needs_acknowledgement ? { acknowledge_total: pending.preview.total } : {}),
    }));
    state.latestOrder = order; clearOrderRules(state); emit({ type: 'order', order });
    say(ctx.language === 'hindi' ? 'ऑर्डर हो गया। नीचे स्थिति देखें।' : ctx.language === 'hinglish' ? 'Order ho gaya. Neeche track karein.' : 'Order placed. You can track it below.');
    state.lastPlacedOrderId = order.id;
  } catch (error) {
    if (error instanceof AppError && ['CONFIRMATION_EXPIRED', 'CONFIRMATION_INVALID', 'CART_CHANGED'].includes(error.code)) {
      await renew(); return true;
    }
    if (!(error instanceof AppError) || error.code === 'CONFIRMATION_USED') {
      // A lost response must not replay a write. Reconcile the committed order first.
      const latest = OrderOut.safeParse(await ctx.call('track_order', {}).catch(() => null));
      if (latest.success && (error instanceof AppError || (latest.data.id !== previousOrder && Date.parse(latest.data.placed_at) >= started - 1000))) {
        state.latestOrder = latest.data; clearOrderRules(state); emit({ type: 'order', order: latest.data }); say(text.existing); state.lastPlacedOrderId = state.latestOrder!.id; return true;
      }
    }
    throw error;
  }
  return true;
}
