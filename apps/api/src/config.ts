import { z } from 'zod';

const schema = z.object({
  PORT: z.coerce.number().default(3000),
  DATABASE_URL: z.string().min(1),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  GOOGLE_CLIENT_IDS: z
    .string()
    .default('')
    .transform((v) => v.split(',').map((s) => s.trim()).filter(Boolean)),
  CORS_ORIGINS: z.string().default('*'),
  // Max requests per minute per IP on login/register/refresh (brute-force protection).
  AUTH_RATE_LIMIT: z.coerce.number().int().min(1).default(10),
  // When to refresh the supermarket catalogs (cron syntax), or "off".
  // Daily at 06:00 by default; weekly on Mondays would be "0 6 * * 1".
  INGEST_CRON: z.string().default('0 6 * * *'),
  INGEST_TZ: z.string().default('Europe/Madrid'),
});

export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return schema.parse(env);
}
