import { AppError } from '@/core/errors';
import { requireUser, route } from '@/lib/http';
import { readBody, voiceLimit } from '@/voice/http';
import { createLiveToken } from '@/voice/live';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

export const POST = route(async req => {
  const profile = await requireUser(req, { allowedKinds: ['session', 'eval'] });
  const query = new URL(req.url).searchParams;
  const language = query.get('language') ?? 'en-IN';
  if ([...query.keys()].some(key => key !== 'language') || query.getAll('language').length > 1
    || (language !== 'en-IN' && language !== 'hi-IN')) {
    throw new AppError('INVALID_INPUT', 'Unsupported voice query.', 'Choose only language=en-IN or language=hi-IN.');
  }
  await readBody(req, 0);
  await voiceLimit(req, profile.userId, 'live');
  const token = await createLiveToken(language, { signal: req.signal });
  return Response.json({
    token, model: 'models/gemini-4-live',
    url: 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1alpha.GenerativeService.BidiGenerateContentConstrained',
    expires_in: 600,
  });
});
