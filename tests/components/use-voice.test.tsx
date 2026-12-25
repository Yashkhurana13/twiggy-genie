// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import useVoice from '@/components/use-voice';
import type { Recording } from '@/lib/voice-recorder';

const recorder = vi.hoisted(() => ({ record: vi.fn(), finish: vi.fn(), stop: vi.fn() }));
const player = vi.hoisted(() => ({ unlock: vi.fn(), play: vi.fn(async () => {}), stop: vi.fn() }));
vi.mock('@/lib/voice-recorder', async original => ({ ...await original<typeof import('@/lib/voice-recorder')>(),
  createVoiceRecorder: () => recorder, recordingAvailable: () => true,
}));
vi.mock('@/lib/voice-player', () => ({ createVoicePlayer: () => player }));

let recorded: (value: Recording) => void;
beforeEach(() => {
  vi.clearAllMocks();
  recorder.record.mockImplementation(() => new Promise<Recording>(resolve => { recorded = resolve; }));
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ text: 'yes', confident: false })));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it.each([undefined, false, true])('uses the optional billWaiting flag (value: %s)', async billWaiting => {
  const send = vi.fn(async () => ({ done: true, orderPlaced: true }));
  const { result } = renderHook(() => useVoice({ enabled: true, billWaiting, send, onDraft: vi.fn(), onSignIn: vi.fn() }));
  act(() => result.current.accept());
  await act(async () => recorded({ kind: 'audio', audio: new Blob(['yes'], { type: 'audio/webm' }) }));
  expect(send).toHaveBeenCalledTimes(billWaiting ? 0 : 1);
  if (billWaiting) expect(result.current.message).toBe("I'm not sure I heard you. Tap the button to order, or say it again.");
});

it('reads billWaiting from the latest render when an existing voice loop finishes transcription', async () => {
  const send = vi.fn(async () => ({ done: true, orderPlaced: true }));
  const { result, rerender } = renderHook(({ billWaiting }) => useVoice({ enabled: true, billWaiting, send, onDraft: vi.fn(), onSignIn: vi.fn() }), { initialProps: { billWaiting: false } });
  act(() => result.current.accept()); rerender({ billWaiting: true });
  await act(async () => recorded({ kind: 'audio', audio: new Blob(['yes'], { type: 'audio/webm' }) }));
  expect(send).not.toHaveBeenCalled(); expect(result.current.active).toBe(false);
  expect(result.current.message).toBe("I'm not sure I heard you. Tap the button to order, or say it again.");
});
