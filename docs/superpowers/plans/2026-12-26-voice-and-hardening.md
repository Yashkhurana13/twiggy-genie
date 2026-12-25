# Voice-to-voice and production fixes

**Goal:** a customer can order by talking to Genie hands-free, using only free speech services, and the site handles failure like a real product.

**Approach:** speech to text, then the existing Genie turn, then text to speech. The conversation itself doesn't change, so every safety check for typed messages also covers spoken ones. A live speech-to-speech model was rejected: it would bypass the reply check and the code that reads the yes. Browser-only speech was rejected as the main path: it doesn't work in every browser and sounds poor in Hinglish. It stays as the fallback.

## Measured on 26 December 2026

| Service | Result |
|---|---|
| Groq `whisper-large-v3` | About 0.5 s. With `language=en` and a Hinglish prompt it writes Hinglish in Roman letters. Silence gives `no_speech_prob` 0.70 to 0.94, real speech at most 0.13 |
| Groq `whisper-large-v3-turbo` | About 0.6 s, slightly worse on dish names. Its `no_speech_prob` was always 0, so it can't be used to detect silence |
| `gemini-3.1-flash-lite` as speech to text | 1.6 s, last resort |
| `gemini-3.8-flash-lite-tts`, streamed | First sound after 1.0 to 1.6 s |
| `gemini-3.8-flash-tts`, streamed | First sound after 1.2 s |

Groq's free limit is 100 requests a day per model.

## Rules for every task

- Free services and the existing keys only (`GROQ_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY`). No new packages.
- Audio and transcripts are never logged or stored by the voice endpoints.
- A spoken yes never completes the second confirmation. That needs a tap.
- Simple, short words on screen. English copy, no jargon.

## The contract between server and browser

**`POST /api/voice/transcribe?language=en-IN|hi-IN`**, session or eval token. The body is raw audio: `audio/webm`, `audio/mp4`, `audio/ogg` or `audio/wav`, at most 2 MB. Answers `{"text": string}`. An empty text means no speech was heard. Text is at most 500 characters.

**`POST /api/voice/speak`**, session or eval token, no body. It speaks the user's own latest saved Genie reply, so nobody can make it read other text. Answers one of:
- `audio/l16; rate=24000; channels=1`: streamed 16-bit little-endian mono samples
- `application/json` `{"text": string, "language": "en-IN" | "hi-IN"}`: the voice service is unavailable, so the browser should read this text
- 204: there is nothing to say

**Errors** use the normal shape: 400 `INVALID_INPUT`, 401, 413 for size, 415 for type, 429 `RATE_LIMITED`, 503 `VOICE_UNAVAILABLE`.

## Tasks

- [ ] **1. Voice service** (server: `src/voice/`, `src/app/api/voice/`, `src/genie/engine.ts`, `src/genie/conversation.ts`)
- [ ] **2. Voice screen** (browser: `src/lib/voice*.ts`, `src/components/chat.tsx`, a voice bar)
- [ ] **3. Production fixes** (`src/proxy.ts`, `next.config.ts`, error pages, manifest, logs, CI)
- [ ] **4. Docs, real-audio test, reviews, release**

Tasks 1, 2 and 3 touch different files and run in parallel.

## What could go wrong, and the expected behaviour

- Genie hears itself: the microphone is off while it speaks.
- Background noise: nothing is sent unless the browser detected speech, and near-silent results are dropped.
- The microphone is refused or missing: a short message, and typing still works.
- The panel closes or the tab is hidden mid-sentence: recording, playback and pending requests stop.
- A free limit runs out: the next service is tried, then the browser's own voice or typing.
