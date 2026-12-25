import { readConversation } from '@/genie/conversation';
import { requireUser, route } from '@/lib/http';
import { readBody, voiceLimit } from '@/voice/http';
import { openSpeech } from '@/voice/speak';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

export const POST = route(async req => {
  const profile = await requireUser(req, { allowedKinds: ['session', 'eval'] });
  await readBody(req, 0);
  await voiceLimit(req, profile.userId, 'speak');
  const { speech: text, language } = await readConversation(profile.userId);
  if (!text) return new Response(null, { status: 204 });
  const stream = await openSpeech(text, { signal: req.signal });
  return stream ? new Response(stream, { headers: { 'content-type': 'audio/l16; rate=24000; channels=1' } })
    : Response.json({ text, language: language === 'hindi' ? 'hi-IN' : 'en-IN' });
});
