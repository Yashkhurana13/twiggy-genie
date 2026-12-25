import { z } from 'zod';
import { viewCart } from '@/core/cart';
import { runTurn, turnError } from '@/genie/engine';
import { readConversation, resetConversation, visibleConversation } from '@/genie/conversation';
import { clientIp, requireUser, route } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;
const allowedKinds = ['session', 'eval'] as const;
const inputSchema = z.strictObject({
  text: z.string().optional(), action: z.enum(['confirm', 'reject']).optional(),
  bill: z.string().min(1).max(100).optional(),
  choose_dish_id: z.string().min(1).max(100).optional(), via: z.enum(['typed', 'voice']),
}).refine(value => [Boolean(value.text?.trim()), Boolean(value.action), Boolean(value.choose_dish_id)].filter(Boolean).length === 1, 'Send one message, action or dish choice.');

export const POST = route(async req => {
  const profile = await requireUser(req, { allowedKinds });
  const input = inputSchema.parse(await req.json());
  const abort = new AbortController();
  const disconnected = () => abort.abort();
  req.signal.addEventListener('abort', disconnected, { once: true });
  if (req.signal.aborted) abort.abort();
  const encoder = new TextEncoder();
  const iterator = runTurn(profile, input, { origin: new URL(req.url).origin, ip: clientIp(req), signal: abort.signal });
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        for await (const event of iterator) {
          if (abort.signal.aborted) break;
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
        }
      } finally {
        req.signal.removeEventListener('abort', disconnected);
        if (!abort.signal.aborted) controller.close();
      }
    },
    async cancel() { abort.abort(); await iterator.return(undefined); },
  });
  return new Response(stream, { headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', 'x-accel-buffering': 'no' } });
});
export const GET = route(async req => {
  const profile = await requireUser(req, { allowedKinds });
  const [state, cart] = await Promise.all([readConversation(profile.userId), viewCart(profile)]);
  return Response.json(visibleConversation(state, cart));
});
export const DELETE = route(async req => {
  const profile = await requireUser(req, { allowedKinds });
  try { await resetConversation(profile.userId); }
  catch (error) { return Response.json({ error: { message: turnError(error), next_step: 'Try again in a moment.' } }, { status: 409 }); }
  return Response.json({ ok: true });
});
