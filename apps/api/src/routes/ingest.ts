import type { FastifyInstance } from 'fastify';
import { requireUser } from '../auth/guard.js';
import type { Db } from '../db/client.js';
import { recentRuns } from '../ingest/run.js';

/** Catalog refresh status: last runs with their state (running / succeeded / partial / failed / interrupted). */
export async function ingestRoutes(app: FastifyInstance, { db, jwtSecret }: { db: Db; jwtSecret: string }) {
  app.addHook('preHandler', requireUser(jwtSecret));
  app.get('/ingest/runs', async () => recentRuns(db, 10));
}
