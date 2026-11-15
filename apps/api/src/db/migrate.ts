import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { loadConfig } from '../config.js';
import { createDb } from './client.js';

const config = loadConfig();
const { db, sql } = createDb(config.DATABASE_URL);
await migrate(db, { migrationsFolder: './drizzle' });
await sql.end();
console.log('Migrations applied');
