import { and, eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireUser } from '../auth/guard.js';
import type { Db } from '../db/client.js';
import { favorites, products } from '../db/schema.js';
import { ApiError } from '../errors.js';

const query = z.object({
  // Empty query = browse the catalog.
  q: z.string().trim().max(100).default(''),
  // Comma-separated store ids; omitted or empty = all stores.
  stores: z
    .string()
    .optional()
    .transform((v) => (v ?? '').split(',').map((s) => s.trim()).filter(Boolean)),
  // Only the user's favorites.
  favorites: z
    .enum(['0', '1', 'true', 'false'])
    .optional()
    .transform((v) => v === '1' || v === 'true'),
  // Only discounted products (the Ofertas tab), grouped by store with the biggest discounts first.
  offers: z
    .enum(['0', '1', 'true', 'false'])
    .optional()
    .transform((v) => v === '1' || v === 'true'),
  // Hide meat/fish (vegetarian) or any animal product (vegan); rules in ingest/diet.ts.
  diet: z.enum(['vegetarian', 'vegan']).optional(),
  // Shared category tree (Categorías screen).
  cat1: z.string().trim().max(120).optional(),
  cat2: z.string().trim().max(120).optional(),
  limit: z.coerce.number().int().min(1).max(60).default(30),
  offset: z.coerce.number().int().min(0).max(10_000).default(0),
});

const productParams = z.object({ productId: z.string().uuid() });

const dietFilter = (diet: 'vegetarian' | 'vegan' | undefined) =>
  diet === 'vegan' ? [sql`not p.not_vegan`] : diet === 'vegetarian' ? [sql`not p.not_vegetarian`] : [];

/** Escape LIKE wildcards in user input. */
const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

export async function productRoutes(app: FastifyInstance, { db, jwtSecret }: { db: Db; jwtSecret: string }) {
  app.addHook('preHandler', requireUser(jwtSecret));

  app.get('/stores', async () => {
    const rows = await db.execute(sql`
      select s.id, s.name, count(p.id)::int as "productCount"
      from stores s left join products p on p.store_id = s.id and p.available
      group by s.id, s.name
      order by s.name
    `);
    return [...rows];
  });

  /** The shared category tree with product counts, for the chosen stores (all when empty). */
  app.get('/categories', async (req) => {
    const { stores, diet } = query.pick({ stores: true, diet: true }).parse(req.query);
    const rows = await db.execute<{ cat1: string; cat2: string | null; n: number }>(sql`
      select cat1, cat2, count(*)::int as n
      from products p
      where p.available and p.cat1 is not null
        ${stores.length ? sql`and p.store_id in (${sql.join(stores.map((s) => sql`${s}`), sql`, `)})` : sql``}
        ${sql.join([sql``, ...dietFilter(diet)], sql` and `)}
      group by cat1, cat2
    `);
    const tree = new Map<string, { name: string; count: number; subs: { name: string; count: number }[] }>();
    for (const r of rows) {
      const node = tree.get(r.cat1) ?? { name: r.cat1, count: 0, subs: [] };
      node.count += r.n;
      if (r.cat2) node.subs.push({ name: r.cat2, count: r.n });
      tree.set(r.cat1, node);
    }
    const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, 'es');
    return [...tree.values()].sort(byName).map((n) => ({ ...n, subs: n.subs.sort(byName) }));
  });

  /**
   * Accent- and case-insensitive search (every word must appear in the name, trigram-indexed).
   * Ordering: alphabetical (accent-insensitive), names starting with a number last, with the user's (matching) favorites first.
   * Offers are ordered by store, then biggest discount.
   * Fetches limit+1 rows to tell the client whether there is another page.
   */
  app.get('/products/search', async (req) => {
    const { q, stores, favorites: onlyFavs, offers: onlyOffers, cat1, cat2, diet, limit, offset } = query.parse(req.query);
    const words = q.split(/\s+/).filter(Boolean).slice(0, 6);
    const name = sql`f_unaccent(lower(p.name))`;
    const where = [
      sql`p.available`,
      ...words.map((w) => sql`${name} like f_unaccent(lower(${`%${escapeLike(w)}%`}))`),
      ...(stores.length ? [sql`p.store_id in (${sql.join(stores.map((s) => sql`${s}`), sql`, `)})`] : []),
      ...(onlyFavs ? [sql`f.product_id is not null`] : []),
      ...(onlyOffers ? [sql`p.regular_price > p.price`] : []),
      ...(cat1 ? [sql`p.cat1 = ${cat1}`] : []),
      ...(cat2 ? [sql`p.cat2 = ${cat2}`] : []),
      ...dietFilter(diet),
    ];
    const score = words.length
      ? sql`((${name} like f_unaccent(lower(${`${escapeLike(words[0]!)}%`})))::int + similarity(${name}, f_unaccent(lower(${q}))))`
      : sql`0`;
    const order = onlyOffers
      ? sql`store_name, ${words.length ? sql`score desc,` : sql``} discount desc, name, id`
      : sql`is_fav desc, starts_with_digit, sort_name, id`; // favorites first, then A→Z

    const rows = await db.execute(sql`
      with m as (
        select p.id, p.store_id, s.name as store_name, p.name, p.packaging, p.thumbnail, p.price,
               p.regular_price, p.reference_price, p.reference_format, p.category_path,
               coalesce((p.regular_price - p.price) / nullif(p.regular_price, 0), 0) as discount,
               f_unaccent(lower(p.name)) collate "C" as sort_name,
               -- Names like "6 panes de leche" go after the letters, not first.
               (p.name ~ '^[^[:alpha:]]') as starts_with_digit,
               coalesce(p.category_path[2], p.category_path[1], 'Otros') as category,
               (f.product_id is not null) as is_fav,
               ${score} as score
        from products p
        join stores s on s.id = p.store_id
        left join favorites f on f.product_id = p.id and f.user_id = ${req.userId}
        where ${sql.join(where, sql` and `)}
      )
      select id, store_id as "storeId", store_name as "storeName", name, packaging, thumbnail, price,
             case when regular_price > price then regular_price end as "regularPrice",
             reference_price as "referencePrice", reference_format as "referenceFormat",
             category, is_fav as "isFavorite",
             max(score) over (partition by category) as cat_score, score, category_path, discount, store_name, sort_name, starts_with_digit
      from m
      order by ${order}
      limit ${limit + 1} offset ${offset}
    `);
    const items = [...rows].map(({ cat_score, score, category_path, discount, store_name, sort_name, starts_with_digit, ...rest }) => rest);
    const hasMore = items.length > limit;
    return { items: items.slice(0, limit), nextOffset: hasMore ? offset + limit : null };
  });

  app.get('/favorites/ids', async (req) => {
    const rows = await db
      .select({ productId: favorites.productId })
      .from(favorites)
      .where(eq(favorites.userId, req.userId));
    return rows.map((r) => r.productId);
  });

  app.put('/favorites/:productId', async (req, reply) => {
    const { productId } = productParams.parse(req.params);
    const [exists] = await db.select({ id: products.id }).from(products).where(eq(products.id, productId));
    if (!exists) throw new ApiError('product_not_found', 404);
    await db.insert(favorites).values({ userId: req.userId, productId }).onConflictDoNothing();
    return reply.code(204).send();
  });

  app.delete('/favorites/:productId', async (req, reply) => {
    const { productId } = productParams.parse(req.params);
    await db.delete(favorites).where(and(eq(favorites.userId, req.userId), eq(favorites.productId, productId)));
    return reply.code(204).send();
  });
}
