import { sql } from 'drizzle-orm';
import { boolean, check, doublePrecision, index, integer, jsonb, pgEnum, pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { ALLERGENS, CITIES, DIETS, type OrderRules } from '../core/types';

export const dietEnum = pgEnum('diet', DIETS);
export const allergenEnum = pgEnum('allergen', ALLERGENS);
export const cityEnum = pgEnum('city', CITIES);
export const vegTypeEnum = pgEnum('veg_type', ['veg', 'egg', 'nonveg']);
export const tokenKindEnum = pgEnum('token_kind', ['session', 'mcp', 'eval', 'internal']);
const date = (name: string) => timestamp(name, { withTimezone: true });

export const users = pgTable('users', {
  id: uuid('id').defaultRandom().primaryKey(),
  email: text('email').unique(), password_hash: text('password_hash'), name: text('name').notNull(),
  address_text: text('address_text').notNull(), city: cityEnum('city').notNull(),
  lat: doublePrecision('lat').notNull(), lng: doublePrecision('lng').notNull(),
  diet: dietEnum('diet').notNull(), allergens: allergenEnum('allergens').array().notNull().default(sql`'{}'::allergen[]`),
  default_budget: integer('default_budget'), is_eval: boolean('is_eval').notNull().default(false),
  created_at: date('created_at').notNull().defaultNow(),
}, (t) => [check('users_budget_nonnegative', sql`${t.default_budget} >= 0`)]);

export const accessTokens = pgTable('access_tokens', {
  id: uuid('id').defaultRandom().primaryKey(),
  user_id: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  token_hash: text('token_hash').notNull().unique(), kind: tokenKindEnum('kind').notNull(), label: text('label'),
  expires_at: date('expires_at').notNull(), revoked_at: date('revoked_at'),
}, (t) => [index('access_tokens_user_idx').on(t.user_id)]);

export const restaurants = pgTable('restaurants', {
  id: text('id').primaryKey(), name: text('name').notNull(), city: cityEnum('city').notNull(),
  cuisine: text('cuisine').notNull(), raw_description: text('raw_description').notNull(),
  lat: doublePrecision('lat').notNull(), lng: doublePrecision('lng').notNull(),
  rating: doublePrecision('rating').notNull(), open_hours: text('open_hours').notNull(),
  is_open: boolean('is_open').notNull(), price_band: integer('price_band').notNull(),
}, (t) => [index('restaurants_city_idx').on(t.city)]);

export const dishes = pgTable('dishes', {
  id: text('id').primaryKey(), restaurant_id: text('restaurant_id').notNull().references(() => restaurants.id),
  name: text('name').notNull(), veg_type: vegTypeEnum('veg_type').notNull(), jain_friendly: boolean('jain_friendly').notNull(),
  spice_level: integer('spice_level').notNull(), allergens: allergenEnum('allergens').array().notNull(),
  extra_allergens: allergenEnum('extra_allergens').array().notNull().default(sql`'{}'::allergen[]`),
  price: integer('price').notNull(), prep_minutes: integer('prep_minutes').notNull(), rating: doublePrecision('rating').notNull(),
}, (t) => [index('dishes_restaurant_idx').on(t.restaurant_id), check('dishes_price_nonnegative', sql`${t.price} >= 0`)]);

export const carts = pgTable('carts', {
  user_id: uuid('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  restaurant_id: text('restaurant_id').references(() => restaurants.id), updated_at: date('updated_at').notNull().defaultNow(),
  rule_diets: dietEnum('rule_diets').array().notNull().default(sql`'{}'::diet[]`),
  rule_allergens: allergenEnum('rule_allergens').array().notNull().default(sql`'{}'::allergen[]`), rule_max_total: integer('rule_max_total'),
}, (t) => [check('carts_max_total_nonnegative', sql`${t.rule_max_total} >= 0`)]);

export const cartItems = pgTable('cart_items', {
  user_id: uuid('user_id').notNull().references(() => carts.user_id, { onDelete: 'cascade' }),
  dish_id: text('dish_id').notNull().references(() => dishes.id), quantity: integer('quantity').notNull(),
}, (t) => [primaryKey({ columns: [t.user_id, t.dish_id] }), check('cart_items_quantity_range', sql`${t.quantity} between 1 and 20`)]);

export const previews = pgTable('previews', {
  id: uuid('id').defaultRandom().primaryKey(), user_id: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  confirmation_hash: text('confirmation_hash').notNull().unique(), cart_hash: text('cart_hash').notNull(),
  snapshot: jsonb('snapshot').$type<Record<string, unknown>>().notNull(), total: integer('total').notNull(),
  expires_at: date('expires_at').notNull(), used_at: date('used_at'),
}, (t) => [index('previews_user_idx').on(t.user_id), check('previews_total_nonnegative', sql`${t.total} >= 0`)]);

export const orders = pgTable('orders', {
  id: uuid('id').defaultRandom().primaryKey(), user_id: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  preview_id: uuid('preview_id').notNull().unique().references(() => previews.id),
  restaurant_id: text('restaurant_id').notNull().references(() => restaurants.id), address_text: text('address_text').notNull(),
  total: integer('total').notNull(), eta_minutes: integer('eta_minutes').notNull(),
  placed_at: date('placed_at').notNull().defaultNow(), cancelled_at: date('cancelled_at'),
}, (t) => [index('orders_user_placed_idx').on(t.user_id, t.placed_at), check('orders_total_nonnegative', sql`${t.total} >= 0`)]);

export const orderItems = pgTable('order_items', {
  order_id: uuid('order_id').notNull().references(() => orders.id, { onDelete: 'cascade' }),
  dish_id: text('dish_id').notNull().references(() => dishes.id), name: text('name').notNull(),
  unit_price: integer('unit_price').notNull(), quantity: integer('quantity').notNull(),
}, (t) => [primaryKey({ columns: [t.order_id, t.dish_id] }), check('order_items_quantity_range', sql`${t.quantity} between 1 and 20`), check('order_items_price_nonnegative', sql`${t.unit_price} >= 0`)]);

export const conversations = pgTable('conversations', {
  user_id: uuid('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  messages: jsonb('messages').$type<unknown[]>().notNull().default([]),
  order_rules: jsonb('order_rules').$type<OrderRules>().notNull().default({ diets: [], allergens: [], maxTotal: null }),
  pending_confirmation: jsonb('pending_confirmation').$type<Record<string, unknown>>(),
  options: jsonb('options').$type<unknown[]>().notNull().default([]),
  known_facts: jsonb('known_facts').$type<Record<string, unknown>>().notNull().default({}),
  reply_language: text('reply_language').notNull().default('english'),
  lock_owner: uuid('lock_owner'), lock_expires_at: date('lock_expires_at'),
  clarify_streak: integer('clarify_streak').notNull().default(0), updated_at: date('updated_at').notNull().defaultNow(),
});

export const genieMemories = pgTable('genie_memories', {
  user_id: uuid('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  items: jsonb('items').$type<import('@/genie/memory').MemoryItem[]>().notNull().default([]),
  last_chats: jsonb('last_chats').$type<import('@/genie/memory').LastChat[]>().notNull().default([]),
  pending: jsonb('pending').$type<import('@/genie/memory').PendingChat[]>().notNull().default([]),
  tombstones: jsonb('tombstones').$type<import('@/genie/memory').Tombstone[]>().notNull().default([]),
  conversation_summary: jsonb('conversation_summary').$type<import('@/genie/memory').ConversationSummary>(),
  older_chats: jsonb('older_chats').$type<import('@/genie/memory').LastChat>(),
  chat_id: uuid('chat_id'),
  version: integer('version').notNull().default(0),
  updated_at: date('updated_at').notNull().defaultNow(),
});

export const orderStreamLeases = pgTable('order_stream_leases', {
  id: uuid('id').defaultRandom().primaryKey(),
  user_id: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  expires_at: date('expires_at').notNull(),
}, (t) => [index('order_stream_leases_user_expiry_idx').on(t.user_id, t.expires_at)]);

export const usageCounters = pgTable('usage_counters', {
  key: text('key').notNull(), window_start: date('window_start').notNull(), count: integer('count').notNull().default(0),
}, (t) => [primaryKey({ columns: [t.key, t.window_start] })]);
