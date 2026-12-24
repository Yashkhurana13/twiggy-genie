import { and, eq, lt, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db, type Tx } from '@/db/client';
import { carts, conversations, restaurants, users } from '@/db/schema';
import { normaliseAllergens, normaliseCity, normaliseDiet } from './allergens';
import { issueToken } from './auth';
import { AppError } from './errors';
import type { City, Profile } from './types';

const diet = z.string().trim().min(1).transform(normaliseDiet);
const city = z.string().trim().min(1).transform(normaliseCity);
const allergens = z.array(z.string().max(80)).max(40).transform(normaliseAllergens);
const budget = z.number().int().min(0).max(2_147_483_647).nullable();
const name = z.string().trim().min(1).max(100);
const address = z.string().trim().min(1).max(500);
const profileFields = {
  name, address_text: address, city, diet, allergens: allergens.optional(), budget: budget.optional(),
  lat: z.number().min(-90).max(90).optional(), lng: z.number().min(-180).max(180).optional(),
};
const pairedLocation = (value: { lat?: number; lng?: number }) => (value.lat === undefined) === (value.lng === undefined);

export const signUpSchema = z.strictObject({
  ...profileFields, email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(8).max(1024),
}).refine(pairedLocation, 'Supply both latitude and longitude.');
export type SignUpInput = z.input<typeof signUpSchema>;

const evalSchema = z.object({
  diet, city, allergens: allergens.nullish().transform((value) => value ?? []),
  budget: budget.nullish().transform((value) => value ?? undefined),
});
const evalLifetime = 7 * 24 * 60 * 60_000;
const patchSchema = z.strictObject({ ...profileFields, name: name.optional(), address_text: address.optional(), city: city.optional(), diet: diet.optional() })
  .refine(pairedLocation, 'Supply both latitude and longitude.');

function parse<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const result = schema.safeParse(input);
  if (!result.success) throw new AppError('INVALID_INPUT', 'Invalid profile.', 'Check the profile fields and supported values.');
  return result.data;
}

export function profileFromRow(user: typeof users.$inferSelect): Profile {
  return {
    userId: user.id, name: user.name, diet: user.diet, allergens: user.allergens,
    defaultBudget: user.default_budget, city: user.city, lat: user.lat, lng: user.lng, addressText: user.address_text,
  };
}

async function cityCentre(tx: Tx, city: City): Promise<{ lat: number; lng: number }> {
  const [centre] = await tx.select({
    lat: sql<number | null>`avg(${restaurants.lat})::float8`, lng: sql<number | null>`avg(${restaurants.lng})::float8`,
  }).from(restaurants).where(eq(restaurants.city, city));
  if (centre.lat === null || centre.lng === null) {
    throw new AppError('INVALID_INPUT', 'City location is unavailable.', 'Choose a city with restaurants.');
  }
  return { lat: centre.lat, lng: centre.lng };
}

type NewUser = Pick<typeof users.$inferInsert, 'name' | 'address_text' | 'city' | 'diet'> & {
  allergens?: Profile['allergens']; budget?: number | null; lat?: number; lng?: number;
  email?: string; password_hash?: string; is_eval?: boolean;
};

export async function createUser(input: NewUser): Promise<{ userId: string }> {
  return db.transaction(async (tx) => {
    const location = input.lat === undefined || input.lng === undefined
      ? await cityCentre(tx, input.city) : { lat: input.lat, lng: input.lng };
    const [user] = await tx.insert(users).values({
      name: input.name, address_text: input.address_text, city: input.city, diet: input.diet,
      allergens: input.allergens ?? [], default_budget: input.budget ?? null, ...location,
      email: input.email ?? null, password_hash: input.password_hash ?? null, is_eval: input.is_eval ?? false,
    }).onConflictDoNothing({ target: users.email }).returning({ id: users.id });
    if (!user) throw new AppError('EMAIL_TAKEN', 'Email is already registered.', 'Log in or use another email.');
    await tx.insert(carts).values({ user_id: user.id });
    await tx.insert(conversations).values({ user_id: user.id });
    return { userId: user.id };
  });
}

export async function createEvalUser(input: unknown): Promise<string> {
  const data = parse(evalSchema, input);
  await cleanupEvalUsers();
  const { userId } = await createUser({
    ...data, name: 'Eval user', address_text: `${data.city} city centre`, is_eval: true,
  });
  return issueToken(userId, 'eval', { ttlMs: evalLifetime });
}

export async function cleanupEvalUsers(): Promise<void> {
  await db.delete(users).where(and(eq(users.is_eval, true), lt(users.created_at, new Date(Date.now() - evalLifetime))));
}

export async function updateProfile(profile: Profile, input: unknown): Promise<Profile> {
  const data = parse(patchSchema, input);
  return db.transaction(async (tx) => {
    const [current] = await tx.select().from(users).where(eq(users.id, profile.userId)).for('update');
    if (!current) throw new AppError('UNAUTHENTICATED', 'Session is no longer valid.', 'Log in again.');
    const { budget: newBudget, ...changes } = data;
    const location = data.city !== undefined && data.city !== current.city && data.lat === undefined
      ? await cityCentre(tx, data.city) : {};
    const update = { ...changes, ...location, ...(newBudget === undefined ? {} : { default_budget: newBudget }) };
    if (Object.values(update).every((value) => value === undefined)) return profileFromRow(current);
    const [saved] = await tx.update(users).set(update).where(eq(users.id, profile.userId)).returning();
    return profileFromRow(saved);
  });
}
