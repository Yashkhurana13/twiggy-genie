import { afterEach, expect, it, vi } from 'vitest';
import { transcribe } from '@/lib/voice';

afterEach(() => vi.unstubAllGlobals());

it.each([
  [true, true], [false, false], [undefined, false], [null, false], ['true', false], [1, false], [{}, false],
])('only accepts a boolean confidence value from transcription: %j', async (confident, expected) => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ text: 'Yes.', confident })));
  const audio = new Blob(['audio'], { type: 'audio/webm;codecs=opus' }); const signal = new AbortController().signal;
  expect(await transcribe(audio, 'hi-IN', signal)).toEqual({ text: 'Yes.', confident: expected });
  expect(fetch).toHaveBeenCalledExactlyOnceWith('/api/voice/transcribe?language=hi-IN', {
    method: 'POST', body: audio, signal, headers: { 'Content-Type': 'audio/webm' },
  });
});
