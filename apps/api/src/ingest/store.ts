import { eq, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { priceHistory, products, stores } from '../db/schema.js';
import type { NormalizedProduct } from './types.js';

export async function ensureStore(db: Db, id: string, name: string) {
  await db.insert(stores).values({ id, name }).onConflictDoNothing();
}

/** Upserts a batch; records a price_history row only when the price changed (or is new). */
export async function saveProducts(db: Db, storeId: string, batch: NormalizedProduct[]) {
  let changed = 0;
  for (const p of batch) {
    const [existing] = await db
      .select({ id: products.id, price: products.price })
      .from(products)
      .where(sql`${products.storeId} = ${storeId} and ${products.externalId} = ${p.externalId}`);

    const values = { ...p, storeId, updatedAt: new Date() };
    let id = existing?.id;
    if (existing) {
      await db.update(products).set(values).where(eq(products.id, existing.id));
    } else {
      [{ id }] = (await db.insert(products).values(values).returning({ id: products.id })) as [{ id: string }];
    }

    if (p.price != null && (!existing || existing.price !== p.price)) {
      await db.insert(priceHistory).values({ productId: id!, price: p.price });
      changed++;
    }
  }
  return changed;
}
