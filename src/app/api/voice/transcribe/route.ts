import { AppError } from '@/core/errors';
import { requireUser, route } from '@/lib/http';
import { chargeTranscriptionDuration, checkContainer, MAX_AUDIO_BYTES, readBody, voiceLimit } from '@/voice/http';
import { RecordingTooLong } from '@/voice/providers';
import { transcribe } from '@/voice/transcribe';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

export const POST = route(async req => {
  const profile = await requireUser(req, { allowedKinds: ['session', 'eval'] });
  const language = new URL(req.url).searchParams.get('language') ?? 'en-IN';
  if (language !== 'en-IN' && language !== 'hi-IN') throw new AppError('INVALID_INPUT', 'Unsupported language.', 'Choose en-IN or hi-IN.');
  const mimeType = req.headers.get('content-type')?.split(';')[0].trim().toLowerCase() ?? '';
  if (!['audio/webm', 'audio/mp4', 'audio/ogg', 'audio/wav'].includes(mimeType)) throw new AppError('UNSUPPORTED_MEDIA_TYPE', 'Unsupported recording format.', 'Send WebM, MP4, Ogg or WAV audio.');
  const audio = await readBody(req, MAX_AUDIO_BYTES);
  checkContainer(audio, mimeType);
  req.signal.throwIfAborted();
  await voiceLimit(req, profile.userId, 'transcribe');
  try {
    return Response.json(await transcribe(audio, mimeType, language, { signal: req.signal }));
  } catch (error) {
    if (error instanceof RecordingTooLong) await chargeTranscriptionDuration(req, profile.userId, error.duration);
    throw error;
  }
});
