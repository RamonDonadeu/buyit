import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { createDb } from './db/client.js';
import { closeInterruptedRuns, runIngest } from './ingest/run.js';
import { scheduleIngest } from './ingest/schedule.js';

const config = loadConfig();
const { db } = createDb(config.DATABASE_URL);
const app = await buildApp(config, db);

await app.listen({ port: config.PORT, host: '0.0.0.0' });

// Keep prices and offers fresh without anyone running the ingest by hand.
const interrupted = await closeInterruptedRuns(db);
if (interrupted) app.log.warn(`[ingest] ${interrupted} refresh run(s) were interrupted by a restart`);
scheduleIngest(
  config.INGEST_CRON,
  config.INGEST_TZ,
  () => runIngest(db, { trigger: 'schedule', log: (m) => app.log.info(m) }),
  (m) => app.log.info(m),
);
