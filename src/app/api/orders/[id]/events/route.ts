import { errorFields, log, requestId } from '@/lib/log';
import { after } from 'next/server';
import { TOKEN_KINDS } from '@/core/types';
import { trackOrder } from '@/core/orders';
import { acquireOrderStream, ORDER_STREAM_LIFETIME_MS } from '@/core/rate-limit';
import { OrderOut } from '@/core/schemas';
import { requireUser, route } from '@/lib/http';
import { CancelArgs } from '@/mcp/tools';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

export const GET = route(async (req, context) => {
  const id = requestId(req);
  const profile = await requireUser(req, { allowedKinds: TOKEN_KINDS });
  const { order_id } = CancelArgs.parse({ order_id: (await context?.params)?.id });
  const initial = OrderOut.parse(await trackOrder(profile, order_id));
  const release = await acquireOrderStream(profile.userId);
  let finish!: () => void;
  // Register during the request so Vercel keeps lease cleanup alive after disconnect.
  after(new Promise<void>((resolve) => { finish = resolve; }));
  const encoder = new TextEncoder();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let ended = false;
  let closeStream = true;
  let cleanup: Promise<void> | undefined;
  let controller: ReadableStreamDefaultController<Uint8Array>;
  const abort = () => { void stop(); };
  function stop(close = true) {
    if (!close) closeStream = false;
    if (cleanup) return cleanup;
    ended = true;
    clearTimeout(timer);
    clearTimeout(deadline);
    req.signal.removeEventListener('abort', abort);
    cleanup = release().catch((error: unknown) => { log('error', 'order_stream.release.error', { route: '/api/orders/[id]/events', ...errorFields(error) }, id); }).finally(() => {
      if (closeStream) controller.close();
    }).finally(finish);
    return cleanup;
  }
  const stream = new ReadableStream<Uint8Array>({
    start(output) {
      controller = output;
      if (req.signal.aborted) { void stop(); return; }
      req.signal.addEventListener('abort', abort, { once: true });
      deadline = setTimeout(() => { void stop(); }, ORDER_STREAM_LIFETIME_MS);
      const send = (text: string) => { controller.enqueue(encoder.encode(text)); };
      const sendStatus = (event: OrderOut['timeline'][number], order: OrderOut) => {
        send(`event: status\ndata: ${JSON.stringify({ order_id, ...event, order })}\n\n`);
      };
      let seen = initial.timeline.length;
      let heartbeatAt = Date.now();
      send(': heartbeat\n\n');
      sendStatus(initial.timeline.at(-1) ?? { status: initial.status, at: initial.placed_at }, initial);
      if (initial.status === 'DELIVERED' || initial.status === 'CANCELLED') { void stop(); return; }
      async function poll() {
        try {
          // Each core read releases its connection before the next timer is scheduled.
          const current = OrderOut.parse(await trackOrder(profile, order_id));
          if (ended) return;
          for (const event of current.timeline.slice(seen)) sendStatus(event, current);
          seen = current.timeline.length;
          if (current.status === 'DELIVERED' || current.status === 'CANCELLED') { await stop(); return; }
          if (Date.now() - heartbeatAt >= 15_000) {
            send(': heartbeat\n\n');
            heartbeatAt = Date.now();
          }
          timer = setTimeout(poll, 1000);
        } catch (error) {
          if (ended) return;
          log('error', 'order_stream.error', { route: '/api/orders/[id]/events', ...errorFields(error) }, id);
          send(`event: error\ndata: ${JSON.stringify({ code: 'INTERNAL_ERROR', message: 'Order status could not be refreshed.', next_step: 'Reconnect to the order stream.' })}\n\n`);
          await stop();
        }
      }
      timer = setTimeout(poll, 1000);
    },
    cancel() { return stop(false); },
  });
  return new Response(stream, { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-accel-buffering': 'no', 'x-request-id': id } });
});
