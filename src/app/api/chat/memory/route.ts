import { ConversationBusy } from '@/genie/conversation';
import { forgetMemory, readMemory } from '@/genie/memory';
import { requireUser, route } from '@/lib/http';

export const runtime = 'nodejs';
export const GET = route(async req => {
  const profile = await requireUser(req, { allowedKinds: ['session', 'eval'] });
  const memory = await readMemory(profile.userId);
  return Response.json({ items: memory.items.map(({ id, kind, text }) => ({ id, kind, text })), last_chats: [...memory.last_chats, ...(memory.older_chats ? [memory.older_chats] : [])].map(({ at, text }) => ({ at, text })) });
});
export const DELETE = route(async req => {
  const profile = await requireUser(req, { allowedKinds: ['session', 'eval'] });
  try { await forgetMemory(profile.userId, { all: true }); }
  catch (error) {
    if (!(error instanceof ConversationBusy)) throw error;
    return Response.json({ error: { code: 'INVALID_INPUT', message: error.message, next_step: 'Try again in a moment.' } }, { status: 409 });
  }
  return Response.json({ ok: true });
});
