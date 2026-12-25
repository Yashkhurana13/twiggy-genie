import { createHash, randomUUID, scrypt as scryptCallback } from 'node:crypto';
import { promisify } from 'node:util';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { and, count, eq, sql } from 'drizzle-orm';
import { authenticate, issueToken, logIn, signUp } from '@/core/auth';
import { createEvalUser } from '@/core/users';
import { hitLimit } from '@/core/rate-limit';
import * as rateLimits from '@/core/rate-limit';
import { AppError } from '@/core/errors';
import { requireUser, route } from '@/lib/http';
import { db, pool } from '@/db/client';
import { migrateDb } from '@/db/migrate';
import { seed } from '@/db/seed';
import { accessTokens, carts, conversations, restaurants, usageCounters, users } from '@/db/schema';
import { POST as signup } from '@/app/api/auth/signup/route';
import { POST as login } from '@/app/api/auth/login/route';
import { POST as logout } from '@/app/api/auth/logout/route';
import { GET as me, PATCH as patchMe } from '@/app/api/me/route';
import { GET as listTokens, POST as newToken } from '@/app/api/tokens/route';
import { DELETE as revokeToken } from '@/app/api/tokens/[id]/route';
import { POST as evalToken } from '@/app/api/eval/token/route';
import { DEMO_ACCOUNT } from '@/core/demo-account';
import { addToCart, clearCart, viewCart } from '@/core/cart';
import { previewOrder, placeOrder } from '@/core/checkout';
import { cancelOrder, listOrders, trackOrder } from '@/core/orders';
import { resetDb } from '../helpers/db';

const scrypt = promisify(scryptCallback);
const origin = 'https://twiggy.test';
const routeContext = { params: Promise.resolve({}) };
const password = 'a correct horse battery';
const account = {
  email: 'person@example.com', password, name: 'Test person', address_text: '12 Test Road',
  city: 'Bengaluru', diet: 'veg', allergens: ['peanut'], budget: 500,
};
const hash = (token: string) => createHash('sha256').update(token).digest('hex');

function request(path: string, method = 'GET', body?: unknown, headers: Record<string, string> = {}) {
  return new Request(`${origin}${path}`, {
    method, headers: { host: new URL(origin).host, ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

function cookie(response: Response): string {
  const value = response.headers.get('set-cookie');
  expect(value).toBeTruthy();
  return value!.split(';')[0];
}

async function session() {
  const response = await signup(request('/api/auth/signup', 'POST', account, { origin }), routeContext);
  expect(response.status).toBe(201);
  return cookie(response);
}

async function bearer(profile: unknown = { diet: 'veg', city: 'Bengaluru' }) {
  const token = await createEvalUser(profile);
  const user = await authenticate(token);
  expect(user).not.toBeNull();
  return { token, profile: user!.profile, headers: { authorization: `Bearer ${token}` } };
}

async function sessionBearer() {
  const fixture = await bearer();
  const token = await issueToken(fixture.profile.userId, 'session', { ttlMs: 60_000 });
  return { ...fixture, token, headers: { authorization: `Bearer ${token}` } };
}

describe('HTTP boundaries without Postgres', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('requires matching Origin on state-changing cookie requests before running the handler', async () => {
    const wrapped = route(async () => Response.json({ changed: true }));
    for (const suppliedOrigin of [undefined, 'https://other.test', 'null', `${origin}.evil.test`]) {
      const response = await wrapped(request('/api/me', 'PATCH', {}, {
        cookie: 'twg_session=not-a-token', ...(suppliedOrigin ? { origin: suppliedOrigin } : {}),
      }), routeContext);
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ error: { code: 'INVALID_INPUT' } });
    }
    expect((await wrapped(request('/api/me', 'PATCH', {}, { cookie: 'twg_session=x', origin }), routeContext)).status).toBe(200);
  });

  it('allows bearer requests without Origin and read-only cookie requests', async () => {
    const wrapped = route(async () => Response.json({ ok: true }));
    expect((await wrapped(request('/api/me', 'PATCH', {}, { authorization: 'Bearer twg_test' }), routeContext)).status).toBe(200);
    expect((await wrapped(request('/api/me', 'GET', undefined, { cookie: 'twg_session=x' }), routeContext)).status).toBe(200);
  });

  it('does not let a malformed authorization header bypass cookie Origin checks', async () => {
    const wrapped = route(async () => Response.json({ changed: true }));
    expect((await wrapped(request('/api/me', 'PATCH', {}, { cookie: 'twg_session=x', authorization: 'Basic x' }), routeContext)).status).toBe(403);
  });

  it('protects endpoints that issue a session cookie even before a cookie exists', async () => {
    for (const [path, handler] of [
      ['/api/auth/signup', signup], ['/api/auth/login', login],
    ] as const) {
      expect((await handler(request(path, 'POST', {}), routeContext)).status).toBe(403);
    }
  });

  it.each([
    ['INVALID_INPUT', 400], ['UNAUTHENTICATED', 401], ['NOT_FOUND', 404],
    ['RATE_LIMITED', 429], ['EMAIL_TAKEN', 409], ['DIET_BLOCKED', 409],
  ] as const)('maps %s to HTTP %s with recovery guidance', async (code, status) => {
    const response = await route(async () => { throw new AppError(code, 'Safe message', 'Next action'); })(request('/api/me'), routeContext);
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ error: { code, message: 'Safe message', next_step: 'Next action' } });
  });

  it('returns and logs only generic text for unexpected errors', async () => {
    const messages: unknown[][] = [];
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => { messages.push(args); });
    const secret = 'password-and-token-must-stay-private';
    const response = await route(async () => { throw new Error(secret); })(request('/api/me'), routeContext);
    expect(response.status).toBe(500);
    expect(JSON.stringify(await response.json())).not.toContain(secret);
    expect(messages.length).toBeGreaterThan(0);
    expect(JSON.stringify(messages)).not.toContain(secret);
  });

  it('rejects missing credentials, disallowed bearer tokens and malformed cookies', async () => {
    await expect(requireUser(request('/api/me'))).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    await expect(requireUser(request('/api/me', 'GET', undefined, { authorization: 'Bearer twg_test' }), { allowBearer: false }))
      .rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    await expect(requireUser(request('/api/me', 'GET', undefined, { cookie: 'twg_session=%ZZ' })))
      .rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
  });

  it('reports malformed JSON as INVALID_INPUT', async () => {
    vi.spyOn(rateLimits, 'hitLimit').mockResolvedValue(false);
    const response = await signup(new Request(`${origin}/api/auth/signup`, {
      method: 'POST', headers: { host: new URL(origin).host, origin, 'content-type': 'application/json' }, body: '{',
    }), routeContext);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: 'INVALID_INPUT' } });
  });

  it('rejects an exhausted login reservation before looking up or checking a password', async () => {
    vi.spyOn(db, 'insert').mockReturnValue({
      values: () => ({
        onConflictDoUpdate: () => ({ returning: async () => [{ count: 11 }, { count: 11 }] }),
      }),
    } as unknown as ReturnType<typeof db.insert>);
    vi.spyOn(db, 'select').mockImplementation(() => { throw new Error('Password lookup must not run.'); });
    await expect(logIn(account.email, password, '192.0.2.90')).rejects.toMatchObject({ code: 'RATE_LIMITED' });
  });

  it.each([
    ['/api/auth/signup', signup],
  ] as const)('rejects %s before processing the body when its IP limit is exhausted', async (path, handler) => {
    vi.spyOn(rateLimits, 'hitLimit').mockResolvedValue(true);
    const response = await handler(request(path, 'POST', {}, { origin, 'x-forwarded-for': '192.0.2.80' }), routeContext);
    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({ error: { code: 'RATE_LIMITED' } });
  });

  it.each([
    { diet: 'veg', city: 'Mumbai', extra: 'ignored' },
    { diet: 'veg', city: 'Mumbai', allergens: null, budget: null },
  ])('accepts eval compatibility fields before reaching Postgres: %j', async (input) => {
    const databaseReached = new Error('Database boundary reached.');
    vi.spyOn(db, 'delete').mockImplementation(() => { throw databaseReached; });
    await expect(createEvalUser(input)).rejects.toBe(databaseReached);
  });

  it.each([
    { diet: 'veg', city: 'Atlantis' }, { diet: 'vegan', city: 'Mumbai' },
    { diet: 'veg', city: 'Mumbai', allergens: ['xyz'] }, { city: 'Mumbai' }, { diet: 'veg' },
    { diet: 'veg', city: 'Mumbai', budget: -1 }, { diet: 'veg', city: 'Mumbai', budget: 1.5 },
    { diet: 'veg', city: 'Mumbai', allergens: 'peanut' },
  ])('rejects invalid eval profile %j before touching the database', async (input) => {
    await expect(createEvalUser(input)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });
});

describe('accounts and tokens on Postgres', () => {
  beforeAll(async () => { await migrateDb(); await seed(); });
  beforeEach(async () => { await resetDb(); });
  afterEach(() => { vi.restoreAllMocks(); });
  afterAll(async () => { await pool.end(); });

  it('uses scrypt with independent 16-byte salts and stores no plaintext password', async () => {
    const first = await signUp(account);
    const second = await signUp({ ...account, email: 'other@example.com' });
    const saved = await db.select().from(users);
    expect(saved).toHaveLength(2);
    const salts: string[] = [];
    for (const user of saved) {
      expect(user.password_hash).not.toContain(password);
      const [algorithm, salt, derived] = user.password_hash!.split('$');
      expect(algorithm).toBe('scrypt');
      expect(Buffer.from(salt, 'hex')).toHaveLength(16);
      expect(Buffer.from(derived, 'hex')).toEqual(await scrypt(password, Buffer.from(salt, 'hex'), 64));
      salts.push(salt);
    }
    expect(salts[0]).not.toBe(salts[1]);
    expect(await logIn(' PERSON@EXAMPLE.COM ', password)).toEqual(first);
    expect(await logIn('other@example.com', password)).toEqual(second);
    expect(await db.select({ count: count() }).from(carts)).toEqual([{ count: 2 }]);
    expect(await db.select({ count: count() }).from(conversations)).toEqual([{ count: 2 }]);
  });

  it('normalizes emails and refuses duplicate accounts including concurrent signups', async () => {
    const results = await Promise.allSettled([
      signUp(account), signUp({ ...account, email: ' PERSON@EXAMPLE.COM ' }),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'rejected')).toEqual([
      expect.objectContaining({ reason: expect.objectContaining({ code: 'EMAIL_TAKEN' }) }),
    ]);
    expect(await db.select({ count: count() }).from(users)).toEqual([{ count: 1 }]);
  });

  it('returns identical errors for an unknown email and a wrong password', async () => {
    await signUp(account);
    const responses = await Promise.all([
      login(request('/api/auth/login', 'POST', { email: account.email, password: 'incorrect password' }, { origin }), routeContext),
      login(request('/api/auth/login', 'POST', { email: 'unknown@example.com', password }, { origin }), routeContext),
    ]);
    expect(responses.map((response) => response.status)).toEqual([401, 401]);
    expect(await responses[0].json()).toEqual(await responses[1].json());
  });

  it.each(['email', 'IP', 'both'])('refuses a correct password after ten failures by %s until the window ends', async (shared) => {
    const windowMs = 15 * 60_000;
    const start = Math.floor(Date.now() / windowMs) * windowMs;
    const now = vi.spyOn(Date, 'now').mockReturnValue(start + 1);
    await signUp(account);
    const headers = { origin, 'x-forwarded-for': '192.0.2.90, 198.51.100.1' };
    for (let attempt = 0; attempt < 10; attempt++) {
      const email = shared === 'IP' ? `unknown${attempt}@example.com` : account.email;
      const ip = shared === 'email' ? `192.0.2.${attempt}` : '192.0.2.90';
      expect((await login(request('/api/auth/login', 'POST', { email, password: 'wrong password' }, {
        origin, 'x-forwarded-for': `${ip}, 198.51.100.1`,
      }), routeContext)).status).toBe(401);
    }
    const blocked = await login(request('/api/auth/login', 'POST', { email: account.email, password }, headers), routeContext);
    expect(blocked.status).toBe(429);
    expect(await blocked.json()).toMatchObject({ error: { code: 'RATE_LIMITED' } });
    now.mockReturnValue(start + windowMs - 1);
    expect((await login(request('/api/auth/login', 'POST', { email: account.email, password }, headers), routeContext)).status).toBe(429);
    now.mockReturnValue(start + windowMs);
    expect((await login(request('/api/auth/login', 'POST', { email: account.email, password }, headers), routeContext)).status).toBe(200);
  });

  it('allows thirty successful logins in a row by refunding each reserved slot', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.now());
    await signUp(account);
    const headers = { origin, 'x-forwarded-for': '192.0.2.90' };
    for (let attempt = 0; attempt < 30; attempt++) {
      expect((await login(request('/api/auth/login', 'POST', { email: account.email, password }, headers), routeContext)).status).toBe(200);
    }
    const counters = await db.select().from(usageCounters);
    expect(counters).toHaveLength(2);
    expect(counters.every((counter) => counter.count === 0)).toBe(true);
  });

  it('checks at most ten of forty parallel password attempts including one correct password', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.now());
    await signUp(account);
    const responses = await Promise.all(Array.from({ length: 40 }, (_, attempt) =>
      login(request('/api/auth/login', 'POST', {
        email: account.email, password: attempt === 0 ? password : 'wrong password',
      }, { origin, 'x-forwarded-for': '192.0.2.90' }), routeContext)));
    const results = await Promise.all(responses.map(async (response) => ({ status: response.status, body: await response.json() })));
    expect(results.every((result) => [200, 401, 429].includes(result.status))).toBe(true);
    expect(results.filter((result) => result.body.error?.code !== 'RATE_LIMITED').length).toBeLessThanOrEqual(10);
    expect(results.filter((result) => result.body.error?.code === 'RATE_LIMITED').length).toBeGreaterThanOrEqual(30);
  });

  it('refunds only the successful slot after nine failures and keeps those failures counted', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.now());
    await signUp(account);
    const headers = { origin, 'x-forwarded-for': '192.0.2.90' };
    for (let attempt = 0; attempt < 9; attempt++) {
      expect((await login(request('/api/auth/login', 'POST', { email: account.email, password: 'wrong password' }, headers), routeContext)).status).toBe(401);
    }
    expect((await login(request('/api/auth/login', 'POST', { email: account.email, password }, headers), routeContext)).status).toBe(200);
    const counters = await db.select().from(usageCounters);
    expect(counters).toHaveLength(2);
    expect(counters.every((counter) => counter.count === 9)).toBe(true);
    expect((await login(request('/api/auth/login', 'POST', { email: account.email, password: 'wrong password' }, headers), routeContext)).status).toBe(401);
    expect((await login(request('/api/auth/login', 'POST', { email: account.email, password }, headers), routeContext)).status).toBe(429);
  });

  it('does not charge successful direct logIn calls against the email failure limit', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.now());
    const user = await signUp(account);
    for (let attempt = 0; attempt < 12; attempt++) expect(await logIn(account.email, password)).toEqual(user);
    for (let attempt = 0; attempt < 10; attempt++) {
      await expect(logIn(account.email, 'wrong password')).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    }
    await expect(logIn(account.email, 'wrong password')).rejects.toMatchObject({ code: 'RATE_LIMITED' });
  });

  it.each(['email', 'IP', 'both'])('limits parallel login failures by %s to exactly ten ordinary rejections', async (shared) => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.now());
    const responses = await Promise.all(Array.from({ length: 20 }, (_, attempt) =>
      login(request('/api/auth/login', 'POST', {
        email: shared === 'IP' ? `unknown${attempt}@example.com` : 'unknown@example.com', password,
      }, { origin, 'x-forwarded-for': `${shared === 'email' ? `192.0.2.${attempt}` : '192.0.2.100'}, 198.51.100.${attempt}` }), routeContext)));
    expect(responses.filter((response) => response.status === 401)).toHaveLength(10);
    expect(responses.filter((response) => response.status === 429)).toHaveLength(10);
  });

  it('limits login attempts to 10 per normalized email across IP addresses', async () => {
    const windowMs = 15 * 60_000;
    const start = Math.floor(Date.now() / windowMs) * windowMs;
    const now = vi.spyOn(Date, 'now').mockReturnValue(start + 1);
    for (let attempt = 0; attempt < 10; attempt++) {
      expect((await login(request('/api/auth/login', 'POST', {
        email: attempt % 2 ? 'MISSING@EXAMPLE.COM' : 'missing@example.com', password,
      }, { origin, 'x-forwarded-for': `192.0.2.${attempt}` }), routeContext)).status).toBe(401);
    }
    expect((await login(request('/api/auth/login', 'POST', { email: 'missing@example.com', password }, {
      origin, 'x-forwarded-for': '192.0.2.11',
    }), routeContext)).status).toBe(429);
    now.mockReturnValue(start + windowMs - 1);
    expect((await login(request('/api/auth/login', 'POST', { email: 'missing@example.com', password }, { origin }), routeContext)).status).toBe(429);
    now.mockReturnValue(start + windowMs);
    expect((await login(request('/api/auth/login', 'POST', { email: 'missing@example.com', password }, { origin }), routeContext)).status).toBe(401);
  });

  it('limits login attempts per first forwarded IP even when emails and proxies vary', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.now());
    for (let attempt = 0; attempt < 10; attempt++) {
      expect((await login(request('/api/auth/login', 'POST', { email: `person${attempt}@example.com`, password }, {
        origin, 'x-forwarded-for': ` 192.0.2.40 , 198.51.100.${attempt}`,
      }), routeContext)).status).toBe(401);
    }
    expect((await login(request('/api/auth/login', 'POST', { email: 'fresh@example.com', password }, {
      origin, 'x-forwarded-for': '192.0.2.40, 203.0.113.7',
    }), routeContext)).status).toBe(429);
  });

  it('increments limits atomically across concurrent callers and resets in a new window', async () => {
    const windowMs = 15 * 60_000;
    const start = Math.floor(Date.now() / windowMs) * windowMs;
    const now = vi.spyOn(Date, 'now').mockReturnValue(start + 1);
    const results = await Promise.all(Array.from({ length: 20 }, () => hitLimit('concurrent', 10, windowMs)));
    expect(results.filter(Boolean)).toHaveLength(10);
    expect(await hitLimit('independent', 10, windowMs)).toBe(false);
    now.mockReturnValue(start + windowMs - 1);
    expect(await hitLimit('concurrent', 10, windowMs)).toBe(true);
    now.mockReturnValue(start + windowMs);
    expect(await hitLimit('concurrent', 10, windowMs)).toBe(false);
  });

  it('refunds the original counter window without going below zero or changing the new window', async () => {
    const windowMs = 15 * 60_000;
    const start = Math.floor(Date.now() / windowMs) * windowMs;
    const now = vi.spyOn(Date, 'now').mockReturnValue(start + 1);
    const keys = ['test:email', 'test:ip'];
    const reservation = await rateLimits.reserveLimits(keys, 10, windowMs);
    expect(reservation.over).toBe(false);
    now.mockReturnValue(start + windowMs + 1);
    for (const key of keys) expect(await hitLimit(key, 10, windowMs)).toBe(false);
    await rateLimits.releaseLimits(reservation);
    await rateLimits.releaseLimits(reservation);
    const oldWindow = await db.select({ count: usageCounters.count }).from(usageCounters)
      .where(eq(usageCounters.window_start, new Date(start)));
    const newWindow = await db.select({ count: usageCounters.count }).from(usageCounters)
      .where(eq(usageCounters.window_start, new Date(start + windowMs)));
    expect(oldWindow).toEqual([{ count: 0 }, { count: 0 }]);
    expect(newWindow).toEqual([{ count: 1 }, { count: 1 }]);
  });

  it('creates 32-byte prefixed tokens, stores only hashes, and recognizes every token kind', async () => {
    const { userId } = await signUp(account);
    for (const kind of ['session', 'mcp', 'eval', 'internal'] as const) {
      const before = Date.now();
      const token = await issueToken(userId, kind, { label: 'test', ttlMs: 60_000 });
      expect(token).toMatch(/^twg_[0-9a-f]{64}$/);
      const [stored] = await db.select().from(accessTokens).where(eq(accessTokens.token_hash, hash(token)));
      expect(stored.token_hash).toHaveLength(64);
      expect(stored.token_hash).not.toContain(token);
      expect(stored.expires_at.getTime()).toBeGreaterThanOrEqual(before + 60_000);
      expect(await authenticate(token)).toMatchObject({ kind, profile: { userId, name: account.name } });
      expect(await authenticate(`${token.slice(0, -1)}${token.endsWith('0') ? '1' : '0'}`)).toBeNull();
    }
    expect(await authenticate('bad-token')).toBeNull();
  });

  it('signs up and logs in with private secure cookies, and logout revokes the session', async () => {
    const sessionCookie = await session();
    const profileResponse = await me(request('/api/me', 'GET', undefined, { cookie: sessionCookie }), routeContext);
    expect(profileResponse.status).toBe(200);
    const profile = await profileResponse.json();
    expect(profile).toMatchObject({ name: account.name, addressText: account.address_text, defaultBudget: 500 });
    expect(profile).not.toHaveProperty('password_hash');
    const response = await login(request('/api/auth/login', 'POST', { email: account.email, password }, { origin }), routeContext);
    expect(response.status).toBe(200);
    const setCookie = response.headers.get('set-cookie')!;
    for (const flag of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/']) expect(setCookie).toContain(flag);
    expect(response.headers.get('cache-control')).toContain('no-store');
    const activeCookie = cookie(response);
    expect((await logout(request('/api/auth/logout', 'POST', undefined, { cookie: activeCookie, origin }), routeContext)).status).toBe(200);
    expect((await me(request('/api/me', 'GET', undefined, { cookie: activeCookie }), routeContext)).status).toBe(401);
    expect((await me(request('/api/me', 'GET', undefined, { cookie: sessionCookie }), routeContext)).status).toBe(200);
  });

  it('places users without coordinates at their city restaurant average from the database', async () => {
    await db.update(restaurants).set({ lat: sql`${restaurants.lat} + 0.25`, lng: sql`${restaurants.lng} - 0.25` }).where(eq(restaurants.city, 'Mumbai'));
    try {
      const { token } = await bearer({ diet: 'veg', city: 'Mumbai' });
      const [centre] = await db.select({ lat: sql<number>`avg(${restaurants.lat})::float8`, lng: sql<number>`avg(${restaurants.lng})::float8` })
        .from(restaurants).where(eq(restaurants.city, 'Mumbai'));
      const result = await authenticate(token);
      expect(result!.profile.lat).toBeCloseTo(centre.lat, 10);
      expect(result!.profile.lng).toBeCloseTo(centre.lng, 10);
      const { userId } = await signUp(account);
      const [cityCentre] = await db.select({ lat: sql<number>`avg(${restaurants.lat})::float8`, lng: sql<number>`avg(${restaurants.lng})::float8` })
        .from(restaurants).where(eq(restaurants.city, 'Bengaluru'));
      const [user] = await db.select().from(users).where(eq(users.id, userId));
      expect(user.lat).toBeCloseTo(cityCentre.lat, 10);
      expect(user.lng).toBeCloseTo(cityCentre.lng, 10);
    } finally {
      await db.update(restaurants).set({ lat: sql`${restaurants.lat} - 0.25`, lng: sql`${restaurants.lng} + 0.25` }).where(eq(restaurants.city, 'Mumbai'));
    }
  });

  it('preserves exact optional signup coordinates and rejects half a coordinate pair', async () => {
    const { userId } = await signUp({ ...account, lat: 19.1, lng: 72.9 });
    const [user] = await db.select().from(users).where(eq(users.id, userId));
    expect(user).toMatchObject({ lat: 19.1, lng: 72.9 });
    expect((await signup(request('/api/auth/signup', 'POST', { ...account, email: 'new@example.com', lat: 12 }, { origin }), routeContext)).status).toBe(400);
  });

  it('implements the exact eval example with a seven-day token and fresh users', async () => {
    const example = { diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 };
    const before = Date.now();
    const first = await evalToken(request('/api/eval/token', 'POST', example), routeContext);
    const second = await evalToken(request('/api/eval/token', 'POST', example), routeContext);
    expect([first.status, second.status]).toEqual([200, 200]);
    const firstBody = await first.json();
    expect(Object.keys(firstBody)).toEqual(['token']);
    const secondBody = await second.json();
    expect(firstBody.token).not.toBe(secondBody.token);
    const a = await authenticate(firstBody.token);
    const b = await authenticate(secondBody.token);
    expect(a!.profile.userId).not.toBe(b!.profile.userId);
    expect(a).toMatchObject({ kind: 'eval', profile: { diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', defaultBudget: 500 } });
    const [stored] = await db.select().from(accessTokens).where(eq(accessTokens.token_hash, hash(firstBody.token)));
    expect(stored.expires_at.getTime()).toBeGreaterThanOrEqual(before + 7 * 24 * 60 * 60_000);
    expect(stored.expires_at.getTime()).toBeLessThanOrEqual(Date.now() + 7 * 24 * 60 * 60_000);
  });

  it('accepts eval aliases and optional allergens and budget', async () => {
    const { profile } = await bearer({ diet: 'non-veg', city: 'Bangalore' });
    expect(profile).toMatchObject({ diet: 'nonveg', city: 'Bengaluru', allergens: [], defaultBudget: null });
    const other = await bearer({ diet: 'vegetarian', city: 'Bombay', allergens: ['Milk', 'nuts'] });
    expect(other.profile).toMatchObject({ diet: 'veg', city: 'Mumbai', allergens: ['dairy', 'peanut', 'tree_nut'] });
  });

  it.each([
    { extra: 'ignored', user_id: randomUUID(), email: 'ignored@example.com', name: 'Ignored', is_eval: false },
    { allergens: null }, { budget: null }, { allergens: null, budget: null, extra: { nested: true } },
  ])('ignores unknown eval fields and treats null options as missing: %j', async (extras) => {
    const response = await evalToken(request('/api/eval/token', 'POST', { diet: 'non-veg', city: 'Bangalore', ...extras }), routeContext);
    expect(response.status).toBe(200);
    const result = await response.json();
    expect(Object.keys(result)).toEqual(['token']);
    const authenticated = await authenticate(result.token);
    expect(authenticated).toMatchObject({ kind: 'eval', profile: {
      name: 'Eval user', diet: 'nonveg', city: 'Bengaluru', allergens: [], defaultBudget: null,
    } });
    const [user] = await db.select().from(users).where(eq(users.id, authenticated!.profile.userId));
    expect(user).toMatchObject({ email: null, password_hash: null, is_eval: true });
    expect(user.id).not.toBe('user_id' in extras ? extras.user_id : undefined);
  });

  it.each([
    { diet: 'veg', city: 'Atlantis', extra: true }, { diet: 'veg', city: 'Bengaluru', allergens: ['unknown'], extra: true },
    { diet: 'vegan', city: 'Bengaluru', extra: true },
  ])('returns 400 for an unknown eval value %j', async (body) => {
    const response = await evalToken(request('/api/eval/token', 'POST', body), routeContext);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: 'INVALID_INPUT' } });
    expect(await db.select({ count: count() }).from(users)).toEqual([{ count: 0 }]);
  });

  it('limits eval creation to 300 per hour using the first forwarded IP', async () => {
    const windowMs = 60 * 60_000;
    const start = Math.floor(Date.now() / windowMs) * windowMs;
    const now = vi.spyOn(Date, 'now').mockReturnValue(start + 1);
    // Warm the same persistent limiter without creating 300 throwaway accounts.
    const responses = await Promise.all(Array.from({ length: 300 }, (_, attempt) =>
      evalToken(request('/api/eval/token', 'POST', { diet: 'veg', city: 'unknown' }, {
        'x-forwarded-for': `192.0.2.60, 198.51.100.${attempt % 255}`,
      }), routeContext)));
    expect(responses.every((response) => response.status === 400)).toBe(true);
    const body = { diet: 'veg', city: 'Bengaluru' };
    now.mockReturnValue(start + windowMs - 1);
    expect((await evalToken(request('/api/eval/token', 'POST', body, { 'x-forwarded-for': '192.0.2.60, 203.0.113.9' }), routeContext)).status).toBe(429);
    expect((await evalToken(request('/api/eval/token', 'POST', body, { 'x-forwarded-for': '192.0.2.61, 203.0.113.9' }), routeContext)).status).toBe(200);
    now.mockReturnValue(start + windowMs);
    expect((await evalToken(request('/api/eval/token', 'POST', body, { 'x-forwarded-for': '192.0.2.60' }), routeContext)).status).toBe(200);
  });

  it('cleans up only eval users older than seven days when creating another', async () => {
    const old = await bearer();
    const recent = await bearer();
    const normal = await signUp(account);
    const past = new Date(Date.now() - 8 * 24 * 60 * 60_000);
    await db.update(users).set({ created_at: past }).where(eq(users.id, old.profile.userId));
    await db.update(users).set({ created_at: past }).where(eq(users.id, normal.userId));
    await bearer();
    expect(await authenticate(old.token)).toBeNull();
    expect(await authenticate(recent.token)).not.toBeNull();
    expect(await db.select({ id: users.id }).from(users).where(eq(users.id, normal.userId))).toHaveLength(1);
    expect(await db.select().from(carts).where(eq(carts.user_id, old.profile.userId))).toEqual([]);
  });

  it('creates two private demo users with isolated carts, orders, chat and saved allergies', async () => {
    const responses = await Promise.all([
      login(request('/api/auth/login', 'POST', DEMO_ACCOUNT, { origin }), routeContext),
      login(request('/api/auth/login', 'POST', { ...DEMO_ACCOUNT, email: ` ${DEMO_ACCOUNT.email.toUpperCase()} ` }, { origin }), routeContext),
    ]);
    expect(responses.map(response => response.status)).toEqual([200, 200]);
    const a = await requireUser(request('/api/me', 'GET', undefined, { cookie: cookie(responses[0]) }));
    const b = await requireUser(request('/api/me', 'GET', undefined, { cookie: cookie(responses[1]) }));
    expect(await responses[0].json()).toEqual({ userId: a.userId });
    expect(await responses[1].json()).toEqual({ userId: b.userId });
    expect(a.userId).not.toBe(b.userId);
    for (const profile of [a, b]) {
      expect(profile).toMatchObject({ name: 'Demo customer', diet: 'nonveg', allergens: ['peanut'], city: 'Bengaluru', defaultBudget: null, addressText: 'Bengaluru city centre' });
      const [saved] = await db.select().from(users).where(eq(users.id, profile.userId));
      expect(saved).toMatchObject({ is_eval: true, email: null, password_hash: null });
      const [token] = await db.select().from(accessTokens).where(eq(accessTokens.user_id, profile.userId));
      expect(token.kind).toBe('session');
      expect(token.expires_at!.getTime() - Date.now()).toBeGreaterThan(7 * 24 * 60 * 60_000 - 30_000);
      expect(token.expires_at!.getTime() - Date.now()).toBeLessThanOrEqual(7 * 24 * 60 * 60_000);
    }
    expect(responses[0].headers.get('set-cookie')).toContain('Max-Age=604800');
    await addToCart(a, { dish_id: 'D0002' });
    expect((await viewCart(a)).items).toHaveLength(1);
    expect((await viewCart(b)).items).toEqual([]);
    await clearCart(b);
    expect((await viewCart(a)).items).toHaveLength(1);
    await db.update(conversations).set({ messages: [{ role: 'user', text: 'Private meal' }] }).where(eq(conversations.user_id, a.userId));
    const [chatB] = await db.select().from(conversations).where(eq(conversations.user_id, b.userId));
    expect(chatB.messages).toEqual([]);
    expect((await patchMe(request('/api/me', 'PATCH', { allergens: ['dairy'] }, { origin, cookie: cookie(responses[0]) }), routeContext)).status).toBe(200);
    expect(await requireUser(request('/api/me', 'GET', undefined, { cookie: cookie(responses[1]) }))).toMatchObject({ allergens: ['peanut'] });
    const updated = await requireUser(request('/api/me', 'GET', undefined, { cookie: cookie(responses[0]) }));
    const preview = await previewOrder(updated, {});
    const order = await placeOrder(updated, { confirmation_id: preview.confirmation_id });
    expect(await listOrders(b)).toEqual([]);
    await expect(trackOrder(b, order.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(cancelOrder(b, order.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect((await trackOrder(a, order.id)).status).toBe('PLACED');
  });

  it('rejects login profile overrides and user-id injection', async () => {
    for (const extra of [{ profile: 'missing' }, { user_id: randomUUID() }]) {
      expect((await login(request('/api/auth/login', 'POST', { ...DEMO_ACCOUNT, ...extra }, { origin }), routeContext)).status).toBe(400);
    }
  });

  it('gives demo password failures the ordinary login error and failure limits', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.now());
    await signUp(account);
    const failures = [];
    for (const email of [account.email, 'missing@example.com', DEMO_ACCOUNT.email]) {
      const response = await login(request('/api/auth/login', 'POST', { email, password: 'wrong password' }, { origin }), routeContext);
      expect(response.status).toBe(401);
      expect(response.headers.get('set-cookie')).toBeNull();
      failures.push(await response.json());
    }
    expect(failures[2]).toEqual(failures[0]);
    expect(failures[2]).toEqual(failures[1]);
    for (let attempt = 1; attempt < 10; attempt++) {
      expect((await login(request('/api/auth/login', 'POST', { email: ` ${DEMO_ACCOUNT.email.toUpperCase()} `, password: 'wrong password' }, { origin, 'x-forwarded-for': `192.0.2.${attempt}` }), routeContext)).status).toBe(401);
    }
    expect((await login(request('/api/auth/login', 'POST', { email: DEMO_ACCOUNT.email, password: 'wrong password' }, { origin, 'x-forwarded-for': '192.0.2.99' }), routeContext)).status).toBe(429);
    // Successful use of the public account must bypass an exhausted shared email.
    const responses = await Promise.all(Array.from({ length: 30 }, (_, attempt) =>
      login(request('/api/auth/login', 'POST', DEMO_ACCOUNT, { origin, 'x-forwarded-for': `198.51.100.${attempt}` }), routeContext)));
    expect(responses.every(response => response.status === 200)).toBe(true);
    const emailKey = `login:email:${hash(DEMO_ACCOUNT.email)}`;
    const [counter] = await db.select().from(usageCounters).where(eq(usageCounters.key, emailKey));
    expect(counter.count).toBe(11);
  });

  it('does not consume the shared email or normal IP login quota on successful demo sign-ins', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.now());
    const responses = await Promise.all(Array.from({ length: 30 }, () =>
      login(request('/api/auth/login', 'POST', DEMO_ACCOUNT, { origin, 'x-forwarded-for': '192.0.2.90' }), routeContext)));
    expect(responses.every(response => response.status === 200)).toBe(true);
    const ids = await Promise.all(responses.map(response => response.json()));
    expect(new Set(ids.map(body => body.userId)).size).toBe(30);
    const counters = await db.select().from(usageCounters);
    expect(counters.some(counter => counter.key.startsWith('login:'))).toBe(false);
  });

  it('reserves the normalized demo email exactly like an already registered account', async () => {
    await signUp(account);
    const duplicate = await signup(request('/api/auth/signup', 'POST', account, { origin }), routeContext);
    const reserved = await signup(request('/api/auth/signup', 'POST', { ...account, email: ` ${DEMO_ACCOUNT.email.toUpperCase()} ` }, { origin }), routeContext);
    expect(duplicate.status).toBe(409);
    expect(reserved.status).toBe(duplicate.status);
    expect(await reserved.json()).toEqual(await duplicate.json());
    expect(reserved.headers.get('set-cookie')).toBeNull();
    expect(await db.select().from(users).where(eq(users.email, DEMO_ACCOUNT.email))).toEqual([]);
  });

  it('limits signup to 60 per hour per first forwarded IP, including parallel requests', async () => {
    const windowMs = 60 * 60_000;
    const start = Math.floor(Date.now() / windowMs) * windowMs;
    const now = vi.spyOn(Date, 'now').mockReturnValue(start + 1);
    // Invalid bodies consume requests without creating sixty accounts.
    const responses = await Promise.all(Array.from({ length: 61 }, (_, attempt) =>
      signup(request('/api/auth/signup', 'POST', {}, { origin, 'x-forwarded-for': ` 192.0.2.120 , 198.51.100.${attempt}` }), routeContext)));
    expect(responses.filter(response => response.status === 400)).toHaveLength(60);
    expect(responses.filter(response => response.status === 429)).toHaveLength(1);
    now.mockReturnValue(start + windowMs - 1);
    expect((await signup(request('/api/auth/signup', 'POST', account, { origin, 'x-forwarded-for': '192.0.2.120, 203.0.113.1' }), routeContext)).status).toBe(429);
    expect((await signup(request('/api/auth/signup', 'POST', account, { origin, 'x-forwarded-for': '192.0.2.121, 203.0.113.1' }), routeContext)).status).toBe(201);
    now.mockReturnValue(start + windowMs);
    expect((await signup(request('/api/auth/signup', 'POST', { ...account, email: 'next@example.com' }, { origin, 'x-forwarded-for': '192.0.2.120' }), routeContext)).status).toBe(201);
  });

  it('limits demo sign-ins to 60 per hour per first forwarded IP, including parallel requests', async () => {
    const windowMs = 60 * 60_000;
    const start = Math.floor(Date.now() / windowMs) * windowMs;
    const now = vi.spyOn(Date, 'now').mockReturnValue(start + 1);
    const responses = await Promise.all(Array.from({ length: 61 }, (_, attempt) =>
      login(request('/api/auth/login', 'POST', DEMO_ACCOUNT, { origin, 'x-forwarded-for': ` 192.0.2.120 , 198.51.100.${attempt}` }), routeContext)));
    expect(responses.filter(response => response.status === 200)).toHaveLength(60);
    expect(responses.filter(response => response.status === 429)).toHaveLength(1);
    now.mockReturnValue(start + windowMs - 1);
    expect((await login(request('/api/auth/login', 'POST', DEMO_ACCOUNT, { origin, 'x-forwarded-for': '192.0.2.120, 203.0.113.1' }), routeContext)).status).toBe(429);
    expect((await login(request('/api/auth/login', 'POST', DEMO_ACCOUNT, { origin, 'x-forwarded-for': '192.0.2.121, 203.0.113.1' }), routeContext)).status).toBe(200);
    now.mockReturnValue(start + windowMs);
    expect((await login(request('/api/auth/login', 'POST', DEMO_ACCOUNT, { origin, 'x-forwarded-for': '192.0.2.120' }), routeContext)).status).toBe(200);
  });

  it('cleans up old demo and eval users on a demo request while retaining recent and normal users', async () => {
    const oldDemoResponse = await login(request('/api/auth/login', 'POST', DEMO_ACCOUNT, { origin }), routeContext);
    expect(oldDemoResponse.status).toBe(200);
    const oldDemoCookie = cookie(oldDemoResponse);
    const oldDemo = await requireUser(request('/api/me', 'GET', undefined, { cookie: oldDemoCookie }));
    const recentDemoResponse = await login(request('/api/auth/login', 'POST', DEMO_ACCOUNT, { origin }), routeContext);
    expect(recentDemoResponse.status).toBe(200);
    const recentDemoCookie = cookie(recentDemoResponse);
    const oldEval = await bearer();
    const recentEval = await bearer();
    const normal = await signUp(account);
    const past = new Date(Date.now() - 8 * 24 * 60 * 60_000);
    for (const userId of [oldDemo.userId, oldEval.profile.userId, normal.userId]) {
      await db.update(users).set({ created_at: past }).where(eq(users.id, userId));
    }
    expect((await login(request('/api/auth/login', 'POST', DEMO_ACCOUNT, { origin }), routeContext)).status).toBe(200);
    expect((await me(request('/api/me', 'GET', undefined, { cookie: oldDemoCookie }), routeContext)).status).toBe(401);
    expect(await authenticate(oldEval.token)).toBeNull();
    expect((await me(request('/api/me', 'GET', undefined, { cookie: recentDemoCookie }), routeContext)).status).toBe(200);
    expect(await authenticate(recentEval.token)).not.toBeNull();
    expect(await db.select({ id: users.id }).from(users).where(eq(users.id, normal.userId))).toHaveLength(1);
    for (const userId of [oldDemo.userId, oldEval.profile.userId]) {
      expect(await db.select().from(carts).where(eq(carts.user_id, userId))).toEqual([]);
      expect(await db.select().from(conversations).where(eq(conversations.user_id, userId))).toEqual([]);
      expect(await db.select().from(accessTokens).where(eq(accessTokens.user_id, userId))).toEqual([]);
    }
  });

  it('PATCH /api/me updates only the caller, normalizes fields, and recentres on a new city', async () => {
    const a = await sessionBearer();
    const b = await sessionBearer();
    const response = await patchMe(request('/api/me', 'PATCH', {
      name: 'Updated', diet: 'non-veg', allergens: ['Milk'], budget: 700, address_text: 'New home', city: 'Bombay',
    }, a.headers), routeContext);
    expect(response.status).toBe(200);
    const updated = await response.json();
    expect(updated).toMatchObject({ userId: a.profile.userId, name: 'Updated', diet: 'nonveg', allergens: ['dairy'], defaultBudget: 700, addressText: 'New home', city: 'Mumbai' });
    const [centre] = await db.select({ lat: sql<number>`avg(${restaurants.lat})::float8`, lng: sql<number>`avg(${restaurants.lng})::float8` })
      .from(restaurants).where(eq(restaurants.city, 'Mumbai'));
    expect(updated.lat).toBeCloseTo(centre.lat, 10);
    expect(updated.lng).toBeCloseTo(centre.lng, 10);
    expect((await authenticate(b.token))!.profile).toEqual(b.profile);
    expect((await patchMe(request('/api/me', 'PATCH', { user_id: b.profile.userId, name: 'Hijacked' }, a.headers), routeContext)).status).toBe(400);
    expect((await patchMe(request(`/api/me?user_id=${b.profile.userId}`, 'PATCH', { name: 'Still A' }, a.headers), routeContext)).status).toBe(200);
    expect((await authenticate(b.token))!.profile.name).toBe(b.profile.name);
  });

  it('rejects unsafe profile fields, incomplete locations and invalid profile updates', async () => {
    const a = await sessionBearer();
    for (const input of [
      { id: randomUUID() }, { email: 'hijack@example.com' }, { password_hash: 'x' }, { is_eval: false },
      { lat: 12 }, { lng: 77 }, { lat: 91, lng: 77 }, { budget: -1 }, { allergens: ['xyz'] },
    ]) expect((await patchMe(request('/api/me', 'PATCH', input, a.headers), routeContext)).status).toBe(400);
    expect((await authenticate(a.token))!.profile).toEqual(a.profile);
    expect((await patchMe(request('/api/me', 'PATCH', { lat: 12, lng: 77, budget: null }, a.headers), routeContext)).status).toBe(200);
    expect((await authenticate(a.token))!.profile).toMatchObject({ lat: 12, lng: 77, defaultBudget: null });
  });

  it('returns 401 for revoked and expired tokens through bearer and cookie auth', async () => {
    const a = await bearer();
    const expired = await issueToken(a.profile.userId, 'session', { ttlMs: 60_000 });
    await db.update(accessTokens).set({ expires_at: new Date(Date.now() - 1) }).where(eq(accessTokens.token_hash, hash(expired)));
    await db.update(accessTokens).set({ revoked_at: new Date() }).where(eq(accessTokens.token_hash, hash(a.token)));
    for (const headers of [a.headers, { cookie: `twg_session=${expired}` }]) {
      expect((await me(request('/api/me', 'GET', undefined, headers), routeContext)).status).toBe(401);
    }
  });

  it('never falls back to a cookie after a bad bearer token', async () => {
    const sessionCookie = await session();
    expect((await me(request('/api/me', 'GET', undefined, { cookie: sessionCookie, authorization: 'Bearer twg_invalid' }), routeContext)).status).toBe(401);
  });

  it('shows MCP tokens once and prevents listing or revoking another user tokens', async () => {
    const a = await sessionBearer();
    const b = await sessionBearer();
    const response = await newToken(request('/api/tokens', 'POST', { label: 'Laptop' }, a.headers), routeContext);
    expect(response.status).toBe(201);
    const { token } = await response.json();
    expect(await authenticate(token)).toMatchObject({ kind: 'mcp', profile: { userId: a.profile.userId } });
    const list = await listTokens(request('/api/tokens', 'GET', undefined, a.headers), routeContext);
    const rows = await list.json();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ label: 'Laptop', id: expect.any(String), expires_at: expect.any(String) });
    expect(JSON.stringify(rows)).not.toContain(token);
    expect(rows[0]).not.toHaveProperty('token_hash');
    expect(await (await listTokens(request(`/api/tokens?user_id=${a.profile.userId}`, 'GET', undefined, b.headers), routeContext)).json()).toEqual([]);
    const context = { params: Promise.resolve({ id: rows[0].id }) };
    expect((await revokeToken(request(`/api/tokens/${rows[0].id}`, 'DELETE', undefined, b.headers), context)).status).toBe(404);
    expect(await authenticate(token)).not.toBeNull();
    expect((await revokeToken(request(`/api/tokens/${rows[0].id}`, 'DELETE', undefined, a.headers), context)).status).toBe(200);
    expect((await me(request('/api/me', 'GET', undefined, { authorization: `Bearer ${token}` }), routeContext)).status).toBe(401);
    expect(await db.select().from(accessTokens).where(and(eq(accessTokens.user_id, a.profile.userId), eq(accessTokens.kind, 'eval')))).toHaveLength(1);
    expect((await newToken(request('/api/tokens', 'POST', { user_id: b.profile.userId }, a.headers), routeContext)).status).toBe(400);
  });
});
