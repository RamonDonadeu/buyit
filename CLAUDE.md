# Cesta — lista de la compra

Monorepo (npm workspaces): `apps/api` (Fastify + Postgres + Drizzle) and `apps/mobile` (Expo / React
Native, also web). Product notes and plans: `docs/ROADMAP.md`. UI copy is Spanish; code and comments
are English.

## Run
```bash
docker compose up -d                 # Postgres (Docker Desktop must be running)
npm run db:migrate -w apps/api       # apply migrations
npm run api                          # API on :3000 (tsx watch)
cd apps/mobile && npx expo start --web --port 8081   # never with CI=1: it disables reloading
```

## Verify before saying done
```bash
npm run typecheck -w apps/mobile && npm test -w apps/mobile    # app + state machine tests
npx tsc --noEmit -p apps/api && npm test -w apps/api           # API (integration tests need Postgres + ingested catalog)
```
Then check the change in the browser at http://localhost:8081 (mobile viewport).

## Conventions
- **State machines:** read `docs/STATE_MACHINES.md` before touching loading/error/session logic.
  New multi-phase state = a union + pure reducer in `apps/mobile/src/lib/machines/` + a test.
  Failure is always its own state with a *Reintentar* action; offline never logs the user out.
- **Schema changes:** edit `apps/api/src/db/schema.ts`, then
  `DATABASE_URL=postgres://x npx drizzle-kit generate --name=<what>` and `npm run db:migrate`.
- **Supermarket data:** ingestors in `apps/api/src/ingest/` (one per store); shared categories and
  diet flags are rebuilt after each run (`npm run categories:refresh -w apps/api`).
- New Expo route files sometimes need an Expo restart; use `npx expo install` for native packages.
