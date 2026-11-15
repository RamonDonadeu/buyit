import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import Fastify from 'fastify';
import { createGoogleVerifier, type GoogleVerifier } from './auth/google.js';
import { createAuthService } from './auth/service.js';
import type { Config } from './config.js';
import type { Db } from './db/client.js';
import { z } from 'zod';
import { ApiError } from './errors.js';
import { authRoutes } from './routes/auth.js';
import { householdRoutes } from './routes/households.js';
import { listRoutes } from './routes/lists.js';
import { ingestRoutes } from './routes/ingest.js';
import { productRoutes } from './routes/products.js';

export async function buildApp(config: Config, db: Db, overrides: { verifyGoogle?: GoogleVerifier } = {}) {
  const app = Fastify({ logger: process.env.NODE_ENV !== 'test' });

  await app.register(cors, {
    methods: ['GET', 'HEAD', 'POST', 'PATCH', 'PUT', 'DELETE'],
    origin: config.CORS_ORIGINS === '*' ? true : config.CORS_ORIGINS.split(',').map((s) => s.trim()),
  });
  // Global limiter is off; auth routes opt in with their own limits.
  await app.register(rateLimit, { global: false });

  // Accept an empty body with a JSON content-type (some clients send the header on DELETE).
  app.removeContentTypeParser('application/json');
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => {
    if (body === '') return done(null, undefined);
    try {
      done(null, JSON.parse(body as string));
    } catch {
      done(new ApiError('invalid_json', 400), undefined);
    }
  });

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof ApiError) return reply.code(err.status).send({ error: err.code });
    if (err instanceof z.ZodError) return reply.code(400).send({ error: 'invalid_input', issues: err.issues });
    const status = (err as { statusCode?: number }).statusCode;
    if (status === 429) return reply.code(429).send({ error: 'rate_limited' });
    if (status === 400) return reply.code(400).send({ error: 'invalid_input' });
    app.log.error(err);
    return reply.code(500).send({ error: 'internal_error' });
  });

  app.get('/health', async () => ({ ok: true }));

  await app.register(authRoutes, {
    auth: createAuthService(db, config.JWT_SECRET),
    verifyGoogle: overrides.verifyGoogle ?? createGoogleVerifier(config.GOOGLE_CLIENT_IDS),
    jwtSecret: config.JWT_SECRET,
    rateLimit: config.AUTH_RATE_LIMIT,
  });

  const deps = { db, jwtSecret: config.JWT_SECRET };
  await app.register(householdRoutes, deps);
  await app.register(listRoutes, deps);
  await app.register(productRoutes, deps);
  await app.register(ingestRoutes, deps);

  return app;
}
