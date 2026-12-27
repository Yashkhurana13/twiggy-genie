import { scheduleMemory } from '@/genie/schedule-memory';
import { z } from 'zod';
import { ConversationBusy } from '@/genie/conversation';
import { closeSession, summarisePending } from '@/genie/memory';
import { clientIp, optionalJson, requireUser, route } from '@/lib/http';

export const runtime = 'nodejs';
export const maxDuration = 60;
export const POST = route(async req => {
  const profile = await requireUser(req, { allowedKinds: ['session', 'eval'] });
  z.strictObject({}).parse(await optionalJson(req));
  try { await closeSession(profile.userId); }
  catch (error) {
    if (!(error instanceof ConversationBusy)) throw error;
    return Response.json({ error: { code: 'INVALID_INPUT', message: error.message, next_step: 'Try again in a moment.' } }, { status: 409 });
  }
  const ip = clientIp(req);
  scheduleMemory(() => summarisePending(profile.userId, { ip }));
  return Response.json({ ok: true }, { status: 202 });
});
