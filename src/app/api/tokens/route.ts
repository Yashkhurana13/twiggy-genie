import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { issueToken } from '@/core/auth';
import { db } from '@/db/client';
import { accessTokens } from '@/db/schema';
import { requireUser, route } from '@/lib/http';

export const runtime = 'nodejs';
const input = z.strictObject({ label: z.string().trim().min(1).max(80).optional() });

export const GET = route(async (req) => {
  const profile = await requireUser(req);
  const tokens = await db.select({
    id: accessTokens.id, label: accessTokens.label, expires_at: accessTokens.expires_at, revoked_at: accessTokens.revoked_at,
  }).from(accessTokens).where(and(eq(accessTokens.user_id, profile.userId), eq(accessTokens.kind, 'mcp')));
  return Response.json(tokens);
});

export const POST = route(async (req) => {
  const profile = await requireUser(req);
  const { label } = input.parse(await req.json());
  const token = await issueToken(profile.userId, 'mcp', { label, ttlMs: 30 * 24 * 60 * 60_000 });
  return Response.json({ token }, { status: 201 });
});
