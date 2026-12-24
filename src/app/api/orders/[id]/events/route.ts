import { trackOrder } from '@/core/orders';
import { OrderOut } from '@/core/schemas';
import { requireUser, route } from '@/lib/http';
import { CancelArgs } from '@/mcp/tools';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

export const GET = route(async (req, context) => {
  const profile = await requireUser(req);
  const { order_id } = CancelArgs.parse({ order_id: (await context?.params)?.id });
  const initial = OrderOut.parse(await trackOrder(profile, order_id));
  const encoder = new TextEncoder();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let ended = false;
  let controller: ReadableStreamDefaultController<Uint8Array>;
  const abort = () => stop();
  function stop(close = true) {
    if (ended) return;
    ended = true;
    clearTimeout(timer);
    req.signal.removeEventListener('abort', abort);
    if (close) controller.close();
  }
  const stream = new ReadableStream<Uint8Array>({
    start(output) {
      controller = output;
      if (req.signal.aborted) { stop(); return; }
      req.signal.addEventListener('abort', abort, { once: true });
      const send = (text: string) => { controller.enqueue(encoder.encode(text)); };
      const sendStatus = (event: OrderOut['timeline'][number]) => {
        send(`event: status\ndata: ${JSON.stringify({ order_id, ...event })}\n\n`);
      };
      let seen = initial.timeline.length;
      let heartbeatAt = Date.now();
      send(': heartbeat\n\n');
      sendStatus(initial.timeline.at(-1) ?? { status: initial.status, at: initial.placed_at });
      if (initial.status === 'DELIVERED' || initial.status === 'CANCELLED') { stop(); return; }
      async function poll() {
        try {
          // Each core read releases its connection before the next timer is scheduled.
          const current = OrderOut.parse(await trackOrder(profile, order_id));
          if (ended) return;
          for (const event of current.timeline.slice(seen)) sendStatus(event);
          seen = current.timeline.length;
          if (current.status === 'DELIVERED' || current.status === 'CANCELLED') { stop(); return; }
          if (Date.now() - heartbeatAt >= 15_000) {
            send(': heartbeat\n\n');
            heartbeatAt = Date.now();
          }
          timer = setTimeout(poll, 1000);
        } catch {
          if (ended) return;
          console.error('Order stream failed.');
          send(`event: error\ndata: ${JSON.stringify({ code: 'INTERNAL_ERROR', message: 'Order status could not be refreshed.', next_step: 'Reconnect to the order stream.' })}\n\n`);
          stop();
        }
      }
      timer = setTimeout(poll, 1000);
    },
    cancel() { stop(false); },
  });
  return new Response(stream, { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-accel-buffering': 'no' } });
});
