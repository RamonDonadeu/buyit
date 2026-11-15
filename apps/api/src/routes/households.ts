import { randomInt } from 'node:crypto';
import { and, eq, gt } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { requireUser } from '../auth/guard.js';
import type { Db } from '../db/client.js';
import { householdInvites, householdMembers, households, users } from '../db/schema.js';
import { ApiError } from '../errors.js';

const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
// No 0/O/1/I to make codes easy to read aloud.
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const newCode = () => Array.from({ length: 8 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');

const idParams = z.object({ id: z.string().uuid() });
const patchBody = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  size: z.number().int().min(1).max(30).optional(),
});
const joinBody = z.object({ code: z.string().trim().min(4).max(20) });

export async function isMember(db: Db, userId: string, householdId: string) {
  const [row] = await db
    .select({ userId: householdMembers.userId })
    .from(householdMembers)
    .where(and(eq(householdMembers.householdId, householdId), eq(householdMembers.userId, userId)));
  return !!row;
}

/** Every user gets a personal household on first use, so lists always have an owner group. */
async function ensureHousehold(db: Db, userId: string) {
  const mine = await listHouseholds(db, userId);
  if (mine.length > 0) return mine;
  const [u] = await db.select({ name: users.name }).from(users).where(eq(users.id, userId));
  await db.transaction(async (tx) => {
    const [h] = await tx.insert(households).values({ name: `Casa de ${u?.name ?? 'mi familia'}` }).returning();
    await tx.insert(householdMembers).values({ householdId: h!.id, userId, role: 'owner' });
  });
  return listHouseholds(db, userId);
}

async function listHouseholds(db: Db, userId: string) {
  const rows = await db
    .select({ id: households.id, name: households.name, size: households.size, role: householdMembers.role })
    .from(householdMembers)
    .innerJoin(households, eq(households.id, householdMembers.householdId))
    .where(eq(householdMembers.userId, userId));
  const out = [];
  for (const r of rows) {
    const members = await db
      .select({ id: users.id, name: users.name, avatarUrl: users.avatarUrl })
      .from(householdMembers)
      .innerJoin(users, eq(users.id, householdMembers.userId))
      .where(eq(householdMembers.householdId, r.id));
    out.push({ ...r, members });
  }
  return out;
}

export async function householdRoutes(app: FastifyInstance, { db, jwtSecret }: { db: Db; jwtSecret: string }) {
  app.addHook('preHandler', requireUser(jwtSecret));
  const uid = (req: FastifyRequest) => req.userId;

  app.get('/households', async (req) => ensureHousehold(db, uid(req)));

  app.patch('/households/:id', async (req) => {
    const { id } = idParams.parse(req.params);
    const body = patchBody.parse(req.body);
    if (!(await isMember(db, uid(req), id))) throw new ApiError('not_found', 404);
    if (Object.keys(body).length > 0) await db.update(households).set(body).where(eq(households.id, id));
    return (await listHouseholds(db, uid(req))).find((h) => h.id === id);
  });

  app.post('/households/:id/invites', async (req, reply) => {
    const { id } = idParams.parse(req.params);
    if (!(await isMember(db, uid(req), id))) throw new ApiError('not_found', 404);
    const code = newCode();
    const expiresAt = new Date(Date.now() + INVITE_TTL_MS);
    await db.insert(householdInvites).values({ code, householdId: id, createdBy: uid(req), expiresAt });
    return reply.code(201).send({ code, expiresAt });
  });

  app.post('/households/join', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
    const { code } = joinBody.parse(req.body);
    const [invite] = await db
      .select()
      .from(householdInvites)
      .where(and(eq(householdInvites.code, code.toUpperCase()), gt(householdInvites.expiresAt, new Date())));
    if (!invite) throw new ApiError('invalid_code', 404);
    await db
      .insert(householdMembers)
      .values({ householdId: invite.householdId, userId: uid(req) })
      .onConflictDoNothing();
    return (await listHouseholds(db, uid(req))).find((h) => h.id === invite.householdId);
  });
}
