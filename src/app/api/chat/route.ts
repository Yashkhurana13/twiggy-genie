import { z } from 'zod';
import { scheduleMemory } from '@/genie/schedule-memory';
import { viewCart } from '@/core/cart';
import { runTurn, turnError } from '@/genie/engine';
import { ConversationBusy, readConversation, resetConversation, visibleConversation } from '@/genie/conversation';
import { clientIp, requireUser, route } from '@/lib/http';
import { greeting, readMemory, summarisePending } from '@/genie/memory';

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
  let memoryPending = false;
  const ip = clientIp(req);
  scheduleMemory(async () => { if (memoryPending) await summarisePending(profile.userId, { ip }); });
  const encoder = new TextEncoder();
  const iterator = runTurn(profile, input, { origin: new URL(req.url).origin, ip, signal: abort.signal, onMemoryPending: () => { memoryPending = true; } });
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
  const [state, cart, memory] = await Promise.all([readConversation(profile.userId), viewCart(profile), readMemory(profile.userId)]);
  return Response.json({ ...visibleConversation(state, cart), greeting: greeting(profile.name, memory) });
});
export const DELETE = route(async req => {
  const profile = await requireUser(req, { allowedKinds });
  try { await resetConversation(profile.userId); }
  catch (error) {
    if (!(error instanceof ConversationBusy)) throw error;
    return Response.json({ error: { code: 'INVALID_INPUT', message: turnError(error), next_step: 'Try again in a moment.' } }, { status: 409 });
  }
  const ip = clientIp(req);
  scheduleMemory(() => summarisePending(profile.userId, { ip }));
  return Response.json({ ok: true });
});
