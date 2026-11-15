import { eq, inArray } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';
import { createDb } from '../db/client.js';
import { ingestRuns } from '../db/schema.js';
import { closeInterruptedRuns, recentRuns, runIngest, runStatus } from './run.js';
import type { StoreSource } from './types.js';

// Needs the local Postgres from docker-compose. Fake sources reuse existing store ids and touch no products.
const { db, sql } = createDb(process.env.DATABASE_URL ?? 'postgres://listacompra:listacompra@localhost:5432/listacompra');
const created: number[] = [];
afterAll(async () => {
  if (created.length) await db.delete(ingestRuns).where(inArray(ingestRuns.id, created));
  await sql.end();
});

const ok = (id: string): StoreSource => ({ id, name: id, fetch: async function* () {} });
const broken = (id: string): StoreSource => ({
  id,
  name: id,
  // eslint-disable-next-line require-yield
  fetch: async function* () {
    throw new Error(`${id} changed its website`);
  },
});
const quiet = () => {};

async function lastRun() {
  const [run] = await recentRuns(db, 1);
  created.push(run!.id);
  return run!;
}

describe('runStatus', () => {
  const r = (ok: boolean) => ({ store: 's', ok, products: 0, priceChanges: 0 });
  it('maps store outcomes to the run status', () => {
    expect(runStatus([r(true), r(true)])).toBe('succeeded');
    expect(runStatus([r(true), r(false)])).toBe('partial');
    expect(runStatus([r(false), r(false)])).toBe('failed');
    expect(runStatus([])).toBe('failed');
  });
});

describe('runIngest records its lifecycle', () => {
  it('succeeded when every store refreshed', async () => {
    await runIngest(db, { sources: [ok('mercadona'), ok('consum')], log: quiet, refreshDerived: false });
    const run = await lastRun();
    expect(run).toMatchObject({ status: 'succeeded', trigger: 'manual' });
    expect(run.finishedAt).not.toBeNull();
  });

  it('partial when one store failed, with the reason', async () => {
    await runIngest(db, { sources: [ok('mercadona'), broken('consum')], log: quiet, refreshDerived: false, trigger: 'schedule' });
    const run = await lastRun();
    expect(run).toMatchObject({ status: 'partial', trigger: 'schedule' });
    expect(run.results).toEqual(
      expect.arrayContaining([expect.objectContaining({ store: 'consum', ok: false, error: 'consum changed its website' })]),
    );
  });

  it('failed when no store refreshed', async () => {
    await runIngest(db, { sources: [broken('mercadona')], log: quiet, refreshDerived: false });
    expect((await lastRun()).status).toBe('failed');
  });
});

describe('closeInterruptedRuns', () => {
  it('closes scheduled runs left "running" by a restart, but not a fresh manual run', async () => {
    const [scheduled] = await db.insert(ingestRuns).values({ trigger: 'schedule' }).returning();
    const [manual] = await db.insert(ingestRuns).values({ trigger: 'manual' }).returning();
    created.push(scheduled!.id, manual!.id);

    expect(await closeInterruptedRuns(db)).toBeGreaterThanOrEqual(1);
    const [s] = await db.select().from(ingestRuns).where(eq(ingestRuns.id, scheduled!.id));
    const [m] = await db.select().from(ingestRuns).where(eq(ingestRuns.id, manual!.id));
    expect(s!.status).toBe('interrupted');
    expect(m!.status).toBe('running'); // may still be going in another process
  });
});
