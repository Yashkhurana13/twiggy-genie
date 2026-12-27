import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createChatSessionEnd } from '@/lib/chat-session-end';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());
function setup() {
  const fetcher = vi.fn<typeof fetch>(async () => new Response(null, { status: 202 }));
  const session = createChatSessionEnd(fetcher);
  return { session, fetcher };
}
it('sends at most once per completed batch and nothing without turns', async () => {
  const { session, fetcher } = setup(); session.end(); expect(fetcher).not.toHaveBeenCalled();
  session.completed(); session.completed(); session.end(); session.end(); await vi.advanceTimersByTimeAsync(0);
  expect(fetcher).toHaveBeenCalledExactlyOnceWith('/api/chat/end', { method: 'POST', keepalive: true });
  session.completed(); session.end(); expect(fetcher).toHaveBeenCalledTimes(2);
});
it('waits for the running turn without cancelling it', async () => {
  const { session, fetcher } = setup(); let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  session.completed(); session.end(pending); session.end(pending); expect(fetcher).not.toHaveBeenCalled();
  session.completed(); finish(); await vi.advanceTimersByTimeAsync(0); expect(fetcher).toHaveBeenCalledOnce();
});
it('retries a busy response just once after 1.5 seconds', async () => {
  const { session, fetcher } = setup(); fetcher.mockResolvedValue(new Response(null, { status: 409 }));
  session.completed(); session.end(); await vi.advanceTimersByTimeAsync(1499); expect(fetcher).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(1); expect(fetcher).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(5000); expect(fetcher).toHaveBeenCalledTimes(2);
});
it.each(['leave', 'reset'])('does not retry after %s', async action => {
  const { session, fetcher } = setup(); fetcher.mockResolvedValue(new Response(null, { status: 409 }));
  session.completed(); session.end(); await vi.advanceTimersByTimeAsync(0);
  if (action === 'leave') session.leave(); else session.reset();
  await vi.advanceTimersByTimeAsync(1500); expect(fetcher).toHaveBeenCalledOnce();
});
it('ignores network errors and reset cancels deferred ends', async () => {
  const { session, fetcher } = setup(); fetcher.mockRejectedValue(new Error('offline'));
  session.completed(); session.end(); await vi.advanceTimersByTimeAsync(0);
  let finish!: () => void; const pending = new Promise<void>(resolve => { finish = resolve; });
  session.completed(); session.end(pending); session.reset(); finish(); await vi.advanceTimersByTimeAsync(0);
  expect(fetcher).toHaveBeenCalledOnce();
});
