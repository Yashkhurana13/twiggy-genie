import { readConversation } from '@/genie/conversation';
import { requireUser, route } from '@/lib/http';
import { readBody, voiceLimit } from '@/voice/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const POST = route(async req => {
  const profile = await requireUser(req, { allowedKinds: ['session', 'eval'] });
  await readBody(req, 0);
  await voiceLimit(req, profile.userId, 'reply');
  const { speech: text, language } = await readConversation(profile.userId);
  return Response.json({ text, language: language === 'hindi' ? 'hi-IN' : 'en-IN' });
});
