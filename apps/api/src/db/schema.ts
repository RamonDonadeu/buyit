import {
  bigserial,
  boolean,
  index,
  integer,
  primaryKey,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: text('email').notNull().unique(), // always stored lowercase
  name: text('name').notNull(),
  passwordHash: text('password_hash'), // null for Google-only accounts
  googleSub: text('google_sub').unique(),
  avatarUrl: text('avatar_url'),
  // Hook for the future payment layer: 'free' | 'premium'
  plan: text('plan').notNull().default('free'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const refreshTokens = pgTable(
  'refresh_tokens',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('refresh_tokens_user_idx').on(t.userId)],
);

export const stores = pgTable('stores', {
  id: text('id').primaryKey(), // 'mercadona', 'carrefour', ...
  name: text('name').notNull(),
});

export const products = pgTable(
  'products',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    storeId: text('store_id')
      .notNull()
      .references(() => stores.id),
    externalId: text('external_id').notNull(),
    name: text('name').notNull(),
    packaging: text('packaging'),
    thumbnail: text('thumbnail'),
    url: text('url'),
    ean: text('ean'), // for cross-store matching later
    categoryPath: text('category_path').array().notNull().default([]),
    // Shared category tree across stores (see category_map); used by the Categorías screen.
    cat1: text('cat1'),
    cat2: text('cat2'),
    // Diet filters (rules in ingest/diet.ts): the product contains / is meat or fish, or any animal product.
    notVegetarian: boolean('not_vegetarian').notNull().default(false),
    notVegan: boolean('not_vegan').notNull().default(false),
    // Current price snapshot (full history lives in price_history)
    price: numeric('price', { precision: 10, scale: 2 }),
    // Price before the current offer / price drop; null when the product is not discounted.
    regularPrice: numeric('regular_price', { precision: 10, scale: 2 }),
    referencePrice: numeric('reference_price', { precision: 10, scale: 3 }),
    referenceFormat: text('reference_format'), // 'kg', 'L', 'ud'...
    unitSize: numeric('unit_size', { precision: 10, scale: 3 }),
    sizeFormat: text('size_format'),
    available: boolean('available').notNull().default(true),
    raw: jsonb('raw'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('products_store_external_uq').on(t.storeId, t.externalId),
    index('products_ean_idx').on(t.ean),
    index('products_cat_idx').on(t.cat1, t.cat2),
  ],
);

export const priceHistory = pgTable(
  'price_history',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    price: numeric('price', { precision: 10, scale: 2 }).notNull(),
    capturedAt: timestamp('captured_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('price_history_product_idx').on(t.productId, t.capturedAt)],
);

export const households = pgTable('households', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  // People in the family; used to scale recipe/menu cost in phase 2.
  size: integer('size').notNull().default(2),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const householdMembers = pgTable(
  'household_members',
  {
    householdId: uuid('household_id')
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: text('role').notNull().default('member'), // 'owner' | 'member'
    joinedAt: timestamp('joined_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.householdId, t.userId] }), index('household_members_user_idx').on(t.userId)],
);

export const householdInvites = pgTable('household_invites', {
  code: text('code').primaryKey(),
  householdId: uuid('household_id')
    .notNull()
    .references(() => households.id, { onDelete: 'cascade' }),
  createdBy: uuid('created_by')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
});

export const lists = pgTable(
  'lists',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    householdId: uuid('household_id')
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('lists_household_idx').on(t.householdId)],
);

export const listItems = pgTable(
  'list_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    listId: uuid('list_id')
      .notNull()
      .references(() => lists.id, { onDelete: 'cascade' }),
    productId: uuid('product_id').references(() => products.id, { onDelete: 'set null' }),
    name: text('name').notNull(), // free text, or copy of the product name
    quantity: integer('quantity').notNull().default(1),
    checked: boolean('checked').notNull().default(false),
    addedBy: uuid('added_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('list_items_list_idx').on(t.listId)],
);

export const favorites = pgTable(
  'favorites',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.productId] })],
);

/**
 * How a store's own category maps onto the shared tree (Mercadona's: cat1 › cat2).
 * Filled automatically by refreshCategories(); rows with manual=true are never overwritten.
 */
export const categoryMap = pgTable(
  'category_map',
  {
    storeId: text('store_id')
      .notNull()
      .references(() => stores.id, { onDelete: 'cascade' }),
    sourceCategory: text('source_category').notNull(),
    cat1: text('cat1').notNull(),
    cat2: text('cat2'),
    votes: integer('votes').notNull().default(0),
    total: integer('total').notNull().default(0),
    manual: boolean('manual').notNull().default(false),
  },
  (t) => [primaryKey({ columns: [t.storeId, t.sourceCategory] })],
);

/**
 * One catalog refresh (all stores). Lifecycle, see ingest/run.ts:
 *   running ──▶ succeeded (every store ok) | partial (some failed) | failed (all failed / crashed)
 *   running ──(API restarted mid-run)──▶ interrupted
 */
export const ingestRuns = pgTable('ingest_runs', {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  trigger: text('trigger').notNull(), // 'schedule' | 'manual'
  status: text('status').notNull().default('running'),
  startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
  // Per-store outcome: [{ store, ok, products, priceChanges, error? }]
  results: jsonb('results'),
});
