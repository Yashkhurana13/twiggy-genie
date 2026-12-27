import { attempt, available, checkResponse, failed, type VoiceEnvironment } from './providers';

function audioParts(data: string): Uint8Array[] {
  if (data === '[DONE]') return [];
  const event = JSON.parse(data);
  if (event.error) throw new Error('Voice stream failed.');
  const parts = event.candidates?.[0]?.content?.parts ?? [];
  return parts.flatMap((part: { inlineData?: { mimeType: string; data: string } }) => {
    if (!part.inlineData) return [];
    const { mimeType, data } = part.inlineData;
    const [type, ...parameters] = mimeType.toLowerCase().split(';').map(part => part.trim());
    const validParameters = parameters.every(parameter => {
      const [name, ...values] = parameter.split('=').map(part => part.trim());
      const value = values.join('=');
      return name === 'rate' ? value === '24000' : name === 'channels' ? value === '1' : name === 'codec' ? value === 'pcm' : true;
    });
    if (!['audio/l16', 'audio/pcm'].includes(type) || !validParameters || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(data)) throw new Error('Invalid voice audio.');
    return [Buffer.from(data, 'base64')];
  });
}

/** Decode UTF-8 and SSE independently of HTTP chunk boundaries. */
async function* audioEvents(reader: ReadableStreamDefaultReader<Uint8Array>): AsyncGenerator<Uint8Array> {
  const decoder = new TextDecoder();
  let buffer = ''; let data: string[] = []; let odd: number | undefined;
  function* line(value: string) {
    if (value.startsWith('data:')) data.push(value.slice(5).replace(/^ /, ''));
    if (value !== '' || !data.length) return;
    for (const bytes of audioParts(data.join('\n'))) {
      const joined = odd === undefined ? bytes : Buffer.concat([new Uint8Array([odd]), bytes]);
      const length = joined.length - joined.length % 2;
      odd = joined.length % 2 ? joined[joined.length - 1] : undefined;
      if (length) yield joined.subarray(0, length);
    }
    data = [];
  }
  for (;;) {
    const part = await reader.read();
    buffer += part.done ? decoder.decode() : decoder.decode(part.value, { stream: true });
    if (buffer.length > 1_000_000) throw new Error('Voice event too large.');
    let end: number;
    while ((end = buffer.indexOf('\n')) >= 0) {
      yield* line(buffer.slice(0, end).replace(/\r$/, ''));
      buffer = buffer.slice(end + 1);
    }
    if (part.done) { if (buffer) yield* line(buffer.replace(/\r$/, '')); yield* line(''); break; }
  }
  if (odd !== undefined) throw new Error('Incomplete PCM sample.');
}

export async function openSpeech(text: string, options: VoiceEnvironment = {}): Promise<ReadableStream<Uint8Array> | null> {
  const { signal, env = process.env, fetch = globalThis.fetch, now = Date.now } = options;
  signal?.throwIfAborted();
  const key = env.GOOGLE_GENERATIVE_AI_API_KEY;
  if (!key?.trim()) return null;
  const deadline = Date.now() + 7000;
  for (const model of ['gemini-3.8-flash-lite-tts', 'gemini-3.8-flash-tts', 'gemini-3.1-flash-tts-preview']) {
    if (!available(model, now)) continue;
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    const request = attempt(signal, Math.min(3000, remaining));
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    const cancel = () => { void reader?.cancel().catch(() => {}); };
    request.signal.addEventListener('abort', cancel, { once: true });
    const close = () => { request.close(); request.signal.removeEventListener('abort', cancel); };
    try {
      const response = await request.run(() => fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:streamGenerateContent?alt=sse`, {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': key }, signal: request.signal,
        body: JSON.stringify({ contents: [{ parts: [{ text }] }], generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Kore' } } } } }),
      }));
      await checkResponse(response, request);
      if (!response.body) throw new Error('Empty voice stream.');
      reader = response.body.getReader();
      const events = audioEvents(reader);
      const first = await request.run(() => events.next());
      if (first.done) throw new Error('Empty voice stream.');
      request.firstAudio();
      let initial: Uint8Array | undefined = first.value;
      return new ReadableStream<Uint8Array>({
        async pull(controller) {
          try {
            request.signal.throwIfAborted();
            if (initial) { controller.enqueue(initial); initial = undefined; return; }
            const next = await request.run(() => events.next());
            if (next.done) { close(); controller.close(); }
            else controller.enqueue(next.value);
          } catch (error) {
            if (!signal?.aborted) failed('google', model, error, now);
            request.abort(error); cancel(); close();
            // Next.js may log a stream error. Never pass through a provider payload.
            controller.error(signal?.aborted ? new DOMException('Aborted', 'AbortError') : new Error('Voice stream unavailable.'));
          }
        },
        cancel(reason) { request.abort(reason); cancel(); close(); },
      }, { highWaterMark: 0 });
    } catch (error) {
      request.abort(error); cancel(); close();
      signal?.throwIfAborted();
      failed('google', model, error, now);
    }
  }
  return null;
}
