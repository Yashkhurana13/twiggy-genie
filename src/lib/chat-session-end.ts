/** Best-effort memory handoff. Completed turns are counted separately from display messages. */
export function createChatSessionEnd(fetcher: typeof fetch) {
  let completed = 0, sent = 0, epoch = 0;
  let leaving = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  function reset() { ++epoch; completed = sent = 0; clearTimeout(retry); }
  async function send(ticket: number, batch: number, again = false) {
    try {
      const response = await fetcher('/api/chat/end', { method: 'POST', keepalive: true });
      if (response.status === 409 && !again && !leaving && ticket === epoch && batch === sent) {
        retry = setTimeout(() => {
          if (!leaving && ticket === epoch && batch === sent) void send(ticket, batch, true);
        }, 1500);
      }
    } catch {}
  }
  function end(pending?: Promise<void>) {
    const ticket = epoch;
    const flush = () => {
      if (ticket !== epoch || completed === sent) return;
      sent = completed; clearTimeout(retry); void send(ticket, sent);
    };
    if (pending) void pending.then(flush, () => {});
    else flush();
  }
  return {
    completed() { ++completed; }, end, reset,
    leave() { leaving = true; clearTimeout(retry); },
    resume() { leaving = false; },
  };
}
