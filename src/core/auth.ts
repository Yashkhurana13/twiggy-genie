import { createHash, randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { and, eq, gt, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/db/client';
import { accessTokens, users } from '@/db/schema';
import { AppError } from './errors';
import { releaseLimits, reserveLimits } from './rate-limit';
import type { Profile } from './types';
import { createUser, profileFromRow, signUpSchema, type SignUpInput } from './users';

export type { SignUpInput } from './users';
const scrypt = promisify(scryptCallback);
const dummySalt = randomBytes(16);
const dummyHash = randomBytes(64);
const loginSchema = z.strictObject({
  email: z.string().trim().toLowerCase().email().max(254), password: z.string().max(1024),
});

export async function signUp(input: SignUpInput): Promise<{ userId: string }> {
  const parsed = signUpSchema.safeParse(input);
  if (!parsed.success) throw new AppError('INVALID_INPUT', 'Invalid account details.', 'Check your email, password and profile fields.');
  const { password, ...data } = parsed.data;
  const salt = randomBytes(16);
  const derived = await scrypt(password, salt, 64) as Buffer;
  return createUser({ ...data, password_hash: `scrypt$${salt.toString('hex')}$${derived.toString('hex')}` });
}

export async function logIn(email: string, password: string, ip?: string): Promise<{ userId: string }> {
  const parsed = loginSchema.safeParse({ email, password });
  if (!parsed.success) throw new AppError('INVALID_INPUT', 'Invalid login details.', 'Enter your email and password.');
  const emailKey = createHash('sha256').update(parsed.data.email).digest('hex');
  const keys = [`login:email:${emailKey}`];
  if (ip !== undefined) keys.push(`login:ip:${ip}`);
  const reservation = await reserveLimits(keys, 10, 15 * 60_000);
  if (reservation.over) {
    throw new AppError('RATE_LIMITED', 'Too many login attempts.', 'Try again in 15 minutes.');
  }
  const [user] = await db.select({ id: users.id, password_hash: users.password_hash }).from(users).where(eq(users.email, parsed.data.email));
  const stored = user?.password_hash?.match(/^scrypt\$([0-9a-f]{32})\$([0-9a-f]{128})$/);
  // Unknown accounts do the same password work and comparison as existing accounts.
  const salt = stored ? Buffer.from(stored[1], 'hex') : dummySalt;
  const expected = stored ? Buffer.from(stored[2], 'hex') : dummyHash;
  const actual = await scrypt(parsed.data.password, salt, 64) as Buffer;
  const matches = timingSafeEqual(actual, expected);
  if (!matches || !stored || !user) {
    throw new AppError('UNAUTHENTICATED', 'Invalid email or password.', 'Check your credentials and try again.');
  }
  await releaseLimits(reservation);
  return { userId: user.id };
}

export async function issueToken(
  userId: string, kind: 'session' | 'mcp' | 'eval' | 'internal', opts: { label?: string; ttlMs: number },
): Promise<string> {
  if (!Number.isSafeInteger(opts.ttlMs) || opts.ttlMs <= 0 || !Number.isFinite(new Date(Date.now() + opts.ttlMs).getTime())) {
    throw new AppError('INVALID_INPUT', 'Invalid token lifetime.', 'Choose a positive token lifetime.');
  }
  const token = `twg_${randomBytes(32).toString('hex')}`;
  await db.insert(accessTokens).values({
    user_id: userId, token_hash: createHash('sha256').update(token).digest('hex'),
    kind, label: opts.label, expires_at: new Date(Date.now() + opts.ttlMs),
  });
  return token;
}

export async function authenticate(token: string): Promise<{ profile: Profile; kind: string } | null> {
  if (!/^twg_[0-9a-f]{64}$/.test(token)) return null;
  const tokenHash = createHash('sha256').update(token).digest('hex');
  const [row] = await db.select({ user: users, token_hash: accessTokens.token_hash, kind: accessTokens.kind })
    .from(accessTokens).innerJoin(users, eq(users.id, accessTokens.user_id))
    .where(and(eq(accessTokens.token_hash, tokenHash), isNull(accessTokens.revoked_at), gt(accessTokens.expires_at, new Date())));
  if (!row || !timingSafeEqual(Buffer.from(tokenHash, 'hex'), Buffer.from(row.token_hash, 'hex'))) return null;
  return { profile: profileFromRow(row.user), kind: row.kind };
}
