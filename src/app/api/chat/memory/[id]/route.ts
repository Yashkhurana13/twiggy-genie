import { ConversationBusy } from '@/genie/conversation';
import { forgetMemory } from '@/genie/memory';
import { requireUser, route } from '@/lib/http';

export const runtime = 'nodejs';
export const DELETE = route(async (req, context) => {
  const profile = await requireUser(req, { allowedKinds: ['session', 'eval'] });
  const { id } = await context.params;
  try { await forgetMemory(profile.userId, { id }); }
  catch (error) {
    if (!(error instanceof ConversationBusy)) throw error;
    return Response.json({ error: { code: 'INVALID_INPUT', message: error.message, next_step: 'Try again in a moment.' } }, { status: 409 });
  }
  return Response.json({ ok: true });
});
