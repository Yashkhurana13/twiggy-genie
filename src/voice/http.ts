import { createHash } from 'node:crypto';
import { AppError } from '@/core/errors';
import { reserveLimits, releaseLimits } from '@/core/rate-limit';
import { clientIp } from '@/lib/http';

export const MAX_AUDIO_BYTES = 2 * 1024 * 1024;

/** Bound memory and stop the source as soon as it crosses the limit. */
export async function readBody(req: Request, max: number): Promise<Uint8Array> {
  const tooLarge = () => new AppError(max === 0 ? 'INVALID_INPUT' : 'PAYLOAD_TOO_LARGE', max === 0 ? 'Do not send text to this endpoint.' : 'The recording is too large.', max === 0 ? 'Play the saved Genie reply.' : 'Send a recording of at most 2 MB.');
  const length = req.headers.get('content-length');
  if (length !== null && !/^\d+$/.test(length)) throw new AppError('INVALID_INPUT', 'Invalid content length.');
  if (length !== null && Number(length) > max) { void req.body?.cancel().catch(() => {}); throw tooLarge(); }
  req.signal.throwIfAborted();
  if (!req.body) return new Uint8Array();
  const reader = req.body.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  req.signal.addEventListener('abort', cancel, { once: true });
  const chunks: Uint8Array[] = []; let size = 0;
  try {
    for (;;) {
      const part = await reader.read(); req.signal.throwIfAborted();
      if (part.done) break;
      size += part.value.length;
      if (size > max) { cancel(); throw tooLarge(); }
      chunks.push(part.value);
    }
  } finally { req.signal.removeEventListener('abort', cancel); reader.releaseLock(); }
  const body = new Uint8Array(size); let offset = 0;
  for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.length; }
  return body;
}

export function checkContainer(audio: Uint8Array, mimeType: string): void {
  if (audio.length < 100) throw new AppError('INVALID_INPUT', 'The recording is too short.', 'Record a message and try again.');
  const ascii = (start: number, end: number) => String.fromCharCode(...audio.subarray(start, end));
  const matches = mimeType === 'audio/webm' ? [0x1a, 0x45, 0xdf, 0xa3].every((byte, i) => audio[i] === byte)
    : mimeType === 'audio/mp4' ? ascii(4, 8) === 'ftyp'
      : mimeType === 'audio/ogg' ? ascii(0, 4) === 'OggS'
        : mimeType === 'audio/wav' && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WAVE';
  if (!matches) throw new AppError('UNSUPPORTED_MEDIA_TYPE', 'The recording format does not match.', 'Record audio as WebM, MP4, Ogg or WAV.');
}

export async function voiceLimit(req: Request, userId: string, kind: 'transcribe' | 'speak'): Promise<void> {
  const ip = createHash('sha256').update(clientIp(req)).digest('hex');
  const limits = [
    { key: `voice:${kind}:user:${userId}:day`, max: 80, window: 86_400_000 },
    { key: `voice:${kind}:ip:${ip}:day`, max: 150, window: 86_400_000 },
    { key: `voice:${kind}:user:${userId}:minute`, max: 12, window: 60_000 },
  ];
  const reservations: Awaited<ReturnType<typeof reserveLimits>>[] = [];
  try {
    for (const limit of limits) reservations.push(await reserveLimits([limit.key], limit.max, limit.window));
    const retry = Math.max(0, ...reservations.map((r, index) => r.over ? Math.max(1, Math.ceil((r.windowStart.getTime() + limits[index].window - Date.now()) / 1000)) : 0));
    if (retry) throw new AppError('RATE_LIMITED', 'Too many voice requests.', `Try again in ${retry} seconds.`, undefined, retry);
  } catch (error) {
    await Promise.all(reservations.map(releaseLimits));
    throw error;
  }
}
