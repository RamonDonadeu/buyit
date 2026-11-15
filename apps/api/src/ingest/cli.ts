import { loadConfig } from '../config.js';
import { createDb } from '../db/client.js';
import { runIngest, SOURCES } from './run.js';

// Usage: tsx src/ingest/cli.ts <mercadona|consum|all> [mercadona-warehouse]
const [arg = 'all', warehouse] = process.argv.slice(2);
if (warehouse) process.env.MERCADONA_WAREHOUSE = warehouse;

const selected = arg === 'all' ? SOURCES : SOURCES.filter((s) => s.id === arg);
if (selected.length === 0) {
  console.error(`Unknown source "${arg}". Available: ${SOURCES.map((s) => s.id).join(', ')}, all`);
  process.exit(1);
}

const { db, sql } = createDb(loadConfig().DATABASE_URL);
const results = await runIngest(db, { sources: selected, trigger: 'manual' });
await sql.end();
process.exit(results.every((r) => r.ok) ? 0 : 1);
