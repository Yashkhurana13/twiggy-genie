import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { AppError } from '@/core/errors';
import { db } from '@/db/client';
import { accessTokens } from '@/db/schema';
import { requireUser, route } from '@/lib/http';

export const runtime = 'nodejs';
const params = z.strictObject({ id: z.uuid() });

export const DELETE = route(async (req, context) => {
  const profile = await requireUser(req);
  const { id } = params.parse(await context?.params);
  const removed = await db.update(accessTokens).set({ revoked_at: new Date() }).where(and(
    eq(accessTokens.id, id), eq(accessTokens.user_id, profile.userId), eq(accessTokens.kind, 'mcp'),
  )).returning({ id: accessTokens.id });
  if (!removed.length) throw new AppError('NOT_FOUND', 'Token not found.', 'Choose one of your MCP tokens.');
  return Response.json({ ok: true });
});
