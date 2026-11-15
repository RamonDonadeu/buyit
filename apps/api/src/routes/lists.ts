import { and, asc, desc, eq, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { requireUser } from '../auth/guard.js';
import type { Db } from '../db/client.js';
import { householdMembers, listItems, lists, products } from '../db/schema.js';
import { ApiError } from '../errors.js';
import { isMember } from './households.js';

const idParams = z.object({ id: z.string().uuid() });
const createList = z.object({ householdId: z.string().uuid(), name: z.string().trim().min(1).max(80) });
const patchList = z.object({ name: z.string().trim().min(1).max(80) });
const addItem = z
  .object({
    productId: z.string().uuid().optional(),
    name: z.string().trim().min(1).max(200).optional(),
    quantity: z.number().int().min(1).max(999).default(1),
  })
  .refine((v) => v.productId || v.name, { message: 'productId or name required' });
const patchItem = z.object({
  checked: z.boolean().optional(),
  quantity: z.number().int().min(1).max(999).optional(),
  name: z.string().trim().min(1).max(200).optional(),
});

export async function listRoutes(app: FastifyInstance, { db, jwtSecret }: { db: Db; jwtSecret: string }) {
  app.addHook('preHandler', requireUser(jwtSecret));
  const uid = (req: FastifyRequest) => req.userId;

  /** The list, only if the user belongs to its household. */
  async function accessibleList(userId: string, listId: string) {
    const [row] = await db
      .select({ id: lists.id, name: lists.name, householdId: lists.householdId })
      .from(lists)
      .innerJoin(
        householdMembers,
        and(eq(householdMembers.householdId, lists.householdId), eq(householdMembers.userId, userId)),
      )
      .where(eq(lists.id, listId));
    if (!row) throw new ApiError('not_found', 404);
    return row;
  }

  async function itemsOf(listId: string) {
    const rows = await db
      .select({
        id: listItems.id,
        name: listItems.name,
        quantity: listItems.quantity,
        checked: listItems.checked,
        productId: listItems.productId,
        thumbnail: products.thumbnail,
        packaging: products.packaging,
        price: products.price,
        storeId: products.storeId,
      })
      .from(listItems)
      .leftJoin(products, eq(products.id, listItems.productId))
      .where(eq(listItems.listId, listId))
      .orderBy(asc(listItems.checked), desc(listItems.createdAt));
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      quantity: r.quantity,
      checked: r.checked,
      product: r.productId
        ? { id: r.productId, thumbnail: r.thumbnail, packaging: r.packaging, price: r.price, storeId: r.storeId }
        : null,
    }));
  }

  const total = (items: Awaited<ReturnType<typeof itemsOf>>) =>
    items.reduce((sum, i) => sum + (i.product?.price ? Number(i.product.price) * i.quantity : 0), 0);

  app.get('/lists', async (req) => {
    const rows = await db
      .select({
        id: lists.id,
        name: lists.name,
        householdId: lists.householdId,
        createdAt: lists.createdAt,
        itemCount: sql<number>`(select count(*)::int from ${listItems} where ${listItems.listId} = ${lists.id})`,
        checkedCount: sql<number>`(select count(*)::int from ${listItems} where ${listItems.listId} = ${lists.id} and ${listItems.checked})`,
      })
      .from(lists)
      .innerJoin(
        householdMembers,
        and(eq(householdMembers.householdId, lists.householdId), eq(householdMembers.userId, uid(req))),
      )
      .orderBy(desc(lists.createdAt));
    return rows;
  });

  app.post('/lists', async (req, reply) => {
    const body = createList.parse(req.body);
    if (!(await isMember(db, uid(req), body.householdId))) throw new ApiError('not_found', 404);
    const [list] = await db
      .insert(lists)
      .values({ householdId: body.householdId, name: body.name, createdBy: uid(req) })
      .returning();
    return reply.code(201).send(list);
  });

  app.get('/lists/:id', async (req) => {
    const list = await accessibleList(uid(req), idParams.parse(req.params).id);
    const items = await itemsOf(list.id);
    return { ...list, items, estimatedTotal: total(items).toFixed(2) };
  });

  app.patch('/lists/:id', async (req) => {
    const list = await accessibleList(uid(req), idParams.parse(req.params).id);
    const { name } = patchList.parse(req.body);
    await db.update(lists).set({ name }).where(eq(lists.id, list.id));
    return { ...list, name };
  });

  app.delete('/lists/:id', async (req, reply) => {
    const list = await accessibleList(uid(req), idParams.parse(req.params).id);
    await db.delete(lists).where(eq(lists.id, list.id));
    return reply.code(204).send();
  });

  app.post('/lists/:id/items', async (req, reply) => {
    const list = await accessibleList(uid(req), idParams.parse(req.params).id);
    const body = addItem.parse(req.body);

    if (body.productId) {
      const [product] = await db.select().from(products).where(eq(products.id, body.productId));
      if (!product) throw new ApiError('product_not_found', 404);
      // Same product already on the list: bump its quantity instead of duplicating it.
      const [existing] = await db
        .select()
        .from(listItems)
        .where(and(eq(listItems.listId, list.id), eq(listItems.productId, product.id)));
      if (existing) {
        await db
          .update(listItems)
          .set({ quantity: Math.min(999, existing.quantity + body.quantity), checked: false })
          .where(eq(listItems.id, existing.id));
        return reply.code(200).send({ id: existing.id });
      }
      const [item] = await db
        .insert(listItems)
        .values({ listId: list.id, productId: product.id, name: product.name, quantity: body.quantity, addedBy: uid(req) })
        .returning();
      return reply.code(201).send(item);
    }

    const [item] = await db
      .insert(listItems)
      .values({ listId: list.id, name: body.name!, quantity: body.quantity, addedBy: uid(req) })
      .returning();
    return reply.code(201).send(item);
  });

  async function accessibleItem(userId: string, itemId: string) {
    const [row] = await db
      .select({ id: listItems.id })
      .from(listItems)
      .innerJoin(lists, eq(lists.id, listItems.listId))
      .innerJoin(
        householdMembers,
        and(eq(householdMembers.householdId, lists.householdId), eq(householdMembers.userId, userId)),
      )
      .where(eq(listItems.id, itemId));
    if (!row) throw new ApiError('not_found', 404);
    return row;
  }

  app.patch('/items/:id', async (req) => {
    const item = await accessibleItem(uid(req), idParams.parse(req.params).id);
    const body = patchItem.parse(req.body);
    if (Object.keys(body).length > 0) await db.update(listItems).set(body).where(eq(listItems.id, item.id));
    return { ok: true };
  });

  app.delete('/items/:id', async (req, reply) => {
    const item = await accessibleItem(uid(req), idParams.parse(req.params).id);
    await db.delete(listItems).where(eq(listItems.id, item.id));
    return reply.code(204).send();
  });

  // Remove all checked items ("limpiar comprados").
  app.delete('/lists/:id/checked', async (req, reply) => {
    const list = await accessibleList(uid(req), idParams.parse(req.params).id);
    await db.delete(listItems).where(and(eq(listItems.listId, list.id), eq(listItems.checked, true)));
    return reply.code(204).send();
  });

  // Put everything already bought back on the list (people tend to buy the same things every week).
  app.post('/lists/:id/uncheck-all', async (req) => {
    const list = await accessibleList(uid(req), idParams.parse(req.params).id);
    const rows = await db
      .update(listItems)
      .set({ checked: false })
      .where(and(eq(listItems.listId, list.id), eq(listItems.checked, true)))
      .returning({ id: listItems.id });
    return { restored: rows.length };
  });
}
