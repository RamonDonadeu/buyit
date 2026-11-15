import { and, desc, eq, lt, or, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { ingestRuns } from '../db/schema.js';
import { refreshCategories } from './categories.js';
import { refreshDiet } from './diet.js';
import { fetchConsum } from './consum.js';
import { fetchMercadona } from './mercadona.js';
import { ensureStore, saveProducts } from './store.js';
import type { StoreSource } from './types.js';

export const SOURCES: StoreSource[] = [
  { id: 'mercadona', name: 'Mercadona', fetch: () => fetchMercadona(process.env.MERCADONA_WAREHOUSE || 'mad1') },
  { id: 'consum', name: 'Consum', fetch: () => fetchConsum() },
];

export interface IngestResult {
  store: string;
  ok: boolean;
  products: number;
  priceChanges: number;
  error?: string;
}

type Log = (msg: string) => void;

/** Final states of a refresh run (see the ingest_runs table). */
export type IngestRunStatus = 'running' | 'succeeded' | 'partial' | 'failed' | 'interrupted';

/** Every store ok → succeeded; some → partial; none (or nothing ran) → failed. */
export function runStatus(results: IngestResult[]): Exclude<IngestRunStatus, 'running' | 'interrupted'> {
  const ok = results.filter((r) => r.ok).length;
  if (results.length > 0 && ok === results.length) return 'succeeded';
  return ok > 0 ? 'partial' : 'failed';
}

export interface RunOptions {
  sources?: StoreSource[];
  log?: Log;
  trigger?: 'schedule' | 'manual';
  /** Rebuild the shared categories and diet flags afterwards (slow; tests turn it off). */
  refreshDerived?: boolean;
}

/**
 * Downloads each store's catalog into the DB, recording the run in ingest_runs
 * (running → succeeded | partial | failed). One store failing never stops the others.
 */
export async function runIngest(db: Db, opts: RunOptions = {}): Promise<IngestResult[]> {
  const { sources = SOURCES, log = console.log, trigger = 'manual', refreshDerived = true } = opts;
  const [run] = await db.insert(ingestRuns).values({ trigger }).returning({ id: ingestRuns.id });
  let results: IngestResult[] = [];
  try {
    results = await ingestSources(db, sources, log, refreshDerived);
    await db
      .update(ingestRuns)
      .set({ status: runStatus(results), finishedAt: new Date(), results })
      .where(eq(ingestRuns.id, run!.id));
  } catch (e) {
    await db
      .update(ingestRuns)
      .set({ status: 'failed', finishedAt: new Date(), results: { error: e instanceof Error ? e.message : String(e) } })
      .where(eq(ingestRuns.id, run!.id));
    throw e;
  }
  return results;
}

/**
 * Called when the API starts. A scheduled run still "running" lived in the previous API process,
 * so it was cut short: close it as "interrupted". Manual runs (CLI) may legitimately be going on
 * in another process; only those stuck for 6+ hours are closed.
 */
export async function closeInterruptedRuns(db: Db) {
  const rows = await db
    .update(ingestRuns)
    .set({ status: 'interrupted', finishedAt: new Date() })
    .where(
      and(
        eq(ingestRuns.status, 'running'),
        or(eq(ingestRuns.trigger, 'schedule'), lt(ingestRuns.startedAt, sql`now() - interval '6 hours'`)),
      ),
    )
    .returning({ id: ingestRuns.id });
  return rows.length;
}

export async function recentRuns(db: Db, limit = 5) {
  return db.select().from(ingestRuns).orderBy(desc(ingestRuns.startedAt), desc(ingestRuns.id)).limit(limit);
}

async function ingestSources(db: Db, sources: StoreSource[], log: Log, refreshDerived: boolean): Promise<IngestResult[]> {
  const results: IngestResult[] = [];
  for (const source of sources) {
    await ensureStore(db, source.id, source.name);
    const r: IngestResult = { store: source.id, ok: true, products: 0, priceChanges: 0 };
    try {
      for await (const batch of source.fetch()) {
        r.priceChanges += await saveProducts(db, source.id, batch);
        r.products += batch.length;
      }
      log(`[ingest:${source.id}] ${r.products} products, ${r.priceChanges} price changes`);
    } catch (e) {
      r.ok = false;
      r.error = e instanceof Error ? e.message : String(e);
      log(`[ingest:${source.id}] FAILED after ${r.products} products: ${r.error}`);
    }
    results.push(r);
  }
  if (refreshDerived) {
    try {
      await refreshCategories(db, log);
      await refreshDiet(db, log); // uses the shared categories
    } catch (e) {
      log(`[categories] FAILED: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return results;
}
