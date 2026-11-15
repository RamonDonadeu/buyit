import { loadConfig } from '../config.js';
import { createDb } from '../db/client.js';
import { refreshCategories } from './categories.js';
import { refreshDiet } from './diet.js';

// Rebuild the shared category tree and diet flags without downloading the catalogs again.
const { db, sql } = createDb(loadConfig().DATABASE_URL);
await refreshCategories(db);
await refreshDiet(db);
await sql.end();
