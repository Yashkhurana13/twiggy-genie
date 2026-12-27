import { createHash } from 'node:crypto';
import { AppError } from '@/core/errors';
import { reserveLimits, releaseLimits } from '@/core/rate-limit';
import { clientIp } from '@/lib/http';
import { RecordingTooLong } from './providers';

export const MAX_AUDIO_BYTES = 512 * 1024;

/** Bound memory and stop the source as soon as it crosses the limit. */
export async function readBody(req: Request, max: number): Promise<Uint8Array> {
  const tooLarge = () => new AppError(max === 0 ? 'INVALID_INPUT' : 'PAYLOAD_TOO_LARGE', max === 0 ? 'Do not send text to this endpoint.' : 'The recording is too large.', max === 0 ? 'Play the saved Genie reply.' : 'Send a recording of at most 512 KB.');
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
  if (mimeType === 'audio/wav') checkWav(audio);
}

function checkWav(audio: Uint8Array): void {
  const invalid = () => new AppError('INVALID_INPUT', 'Invalid WAV recording.', 'Record a message and try again.');
  const view = new DataView(audio.buffer, audio.byteOffset, audio.byteLength);
  let bytesPerSecond = 0, blockAlign = 0;
  // RIFF and data lengths are supplied by the uploader. Count actual remaining
  // bytes after the data header so forged small lengths cannot hide long audio.
  for (let offset = 12; offset + 8 <= audio.length;) {
    const tag = String.fromCharCode(...audio.subarray(offset, offset + 4));
    const size = view.getUint32(offset + 4, true), start = offset + 8;
    if (tag === 'data') {
      const dataSize = audio.length - start;
      if (!bytesPerSecond || !dataSize || dataSize % blockAlign) throw invalid();
      const duration = dataSize / bytesPerSecond;
      if (duration > 25) throw new RecordingTooLong(duration);
      return;
    }
    if (start + size > audio.length) throw invalid();
    if (tag === 'fmt ') {
      if (size < 16 || bytesPerSecond) throw invalid();
      let encoding = view.getUint16(start, true);
      const channels = view.getUint16(start + 2, true), sampleRate = view.getUint32(start + 4, true);
      const bits = view.getUint16(start + 14, true);
      if (encoding === 0xfffe) {
        if (size < 40 || view.getUint16(start + 16, true) < 22 || 18 + view.getUint16(start + 16, true) > size
          || !view.getUint16(start + 18, true) || view.getUint16(start + 18, true) > bits
          || ![0, 0, 16, 0, 128, 0, 0, 170, 0, 56, 155, 113].every((byte, i) => audio[start + 28 + i] === byte)) throw invalid();
        encoding = view.getUint32(start + 24, true);
      }
      if (![1, 3].includes(encoding) || !channels || !sampleRate || !bits || bits % 8 || bits > 64
        || (encoding === 3 && bits !== 32 && bits !== 64)) throw invalid();
      blockAlign = channels * bits / 8; bytesPerSecond = sampleRate * blockAlign;
      if (view.getUint16(start + 12, true) !== blockAlign || view.getUint32(start + 8, true) !== bytesPerSecond) throw invalid();
    }
    offset = start + size + size % 2;
  }
  throw invalid();
}

function dailyLimits(req: Request, userId: string, kind: 'transcribe' | 'speak' | 'live') {
  // Vercel overwrites x-forwarded-for, so clientIp's first value is trusted here.
  const ip = createHash('sha256').update(clientIp(req)).digest('hex');
  return [
    { key: `voice:${kind}:user:${userId}:day`, max: kind === 'live' ? 20 : 80, window: 86_400_000 },
    { key: `voice:${kind}:ip:${ip}:day`, max: kind === 'live' ? 60 : 150, window: 86_400_000 },
  ];
}

/** The admission already charged one message; retain each extra daily charge even over quota. */
export async function chargeTranscriptionDuration(req: Request, userId: string, duration: number): Promise<void> {
  const limits = dailyLimits(req, userId, 'transcribe');
  for (let unit = 1; unit < Math.ceil(duration / 20); unit++) {
    for (const limit of limits) await reserveLimits([limit.key], limit.max, limit.window);
  }
}

export async function voiceLimit(req: Request, userId: string, kind: 'transcribe' | 'speak' | 'live' | 'reply'): Promise<void> {
  const limits = [
    ...(kind === 'reply' ? [] : dailyLimits(req, userId, kind)),
    { key: `voice:${kind}:user:${userId}:minute`, max: kind === 'live' ? 4 : kind === 'reply' ? 60 : 12, window: 60_000 },
  ];
  const reservations: Awaited<ReturnType<typeof reserveLimits>>[] = [];
  try {
    for (const limit of limits) reservations.push(await reserveLimits([limit.key], limit.max, limit.window));
    const retry = Math.max(0, ...reservations.map((r, index) => r.over ? Math.max(1, Math.ceil((r.windowStart.getTime() + limits[index].window - Date.now()) / 1000)) : 0));
    if (retry) throw new AppError('RATE_LIMITED', 'Too many voice requests.', `Try again in ${retry} seconds.`, undefined, retry);
  } catch (error) {
    await Promise.all(reservations.map(reservation => releaseLimits(reservation)));
    throw error;
  }
}
