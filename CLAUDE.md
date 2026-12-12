# Buy It

Monorepo: `apps/api` (Rust: axum + sqlx + Postgres, its own Cargo project, not an npm workspace)
and `apps/mobile` (Expo / React Native, also web; the only npm workspace). Product notes and plans:
`docs/ROADMAP.md`. UI copy is Spanish; code and comments are English.

## Mobile-first
The app is used mainly on phones: the primary target is the web app / PWA on iPhone and Android,
and the native Expo build must not break. Any change a user can see or touch is designed for a narrow
phone first and follows the `mobile-ui` skill (`.claude/skills/mobile-ui/`), including its
verification checklist. Design reviews follow `.claude/skills/mobile-design-review/`.

## Run
```bash
cp apps/api/.env.example apps/api/.env   # once
docker compose up -d                     # Postgres + API on :3000 (Docker Desktop must be running)
docker compose up -d --build api         # rebuild the API after changing apps/api
cd apps/mobile && npx expo start --web --port 8081   # never with CI=1: it disables reloading
```
The API applies migrations on start. With a local Rust toolchain: `docker compose up -d db`, then
`cd apps/api && cargo run -- serve`. CLI: `listacompra-api ingest <mercadona|consum|dia|all>`,
`listacompra-api categories` (inside the container: `docker compose exec api listacompra-api …`).

## Verify before saying done
```bash
npm run typecheck -w apps/mobile && npm test -w apps/mobile    # app + state machine tests
cd apps/api && cargo clippy --all-targets -- -D warnings && cargo test   # API
```
API integration tests (`apps/api/tests/`) need Postgres in `DATABASE_URL` (default: the
docker-compose one); `tests/lists.rs` and `tests/matching_eval.rs` also need the catalog ingested. Without a local Rust
toolchain, run cargo in a container, e.g.
`docker run --rm --network host -v "$PWD/apps/api:/src" -w /src rust:1-bookworm cargo test`.
Then check the change in the browser at http://localhost:8081 (mobile viewport).

## Conventions
- **State machines:** read `docs/STATE_MACHINES.md` before touching loading/error/session logic.
  New multi-phase state = a union + pure reducer in `apps/mobile/src/lib/machines/` + a test.
  Failure is always its own state with a *Reintentar* action; offline never logs the user out.
- **API contract:** `apps/mobile/src/lib/api.ts` is the client. Errors are `{ "error": code }`;
  timestamps are ISO strings with milliseconds; prices are decimal strings.
- **Schema changes:** add `apps/api/migrations/NNNN_<what>.sql` (statements separated by
  `--> statement-breakpoint`) and register it at the end of `MIGRATIONS` in `apps/api/src/db.rs`
  with a larger `when`. Migrations are recorded in Drizzle's `drizzle.__drizzle_migrations` table,
  so databases migrated by the old TypeScript API keep working.
- **Ingredient matching:** `apps/api/src/matching/` turns "arroz" into a catalog product;
  `hints.txt` holds the expected category per ingredient. After touching either, run
  `cargo test --release --test matching_eval -- --nocapture` and read the suggestions: the figures
  alone do not show a plausible-looking wrong product.
- **Supermarket data:** ingestors in `apps/api/src/ingest/` (one per store, implementing
  `StoreSource`); shared categories and diet flags are rebuilt after each run
  (`listacompra-api categories` to redo them alone).
- **Behind proxies:** set `TRUST_PROXY` (hop count or proxy CIDRs) so rate limiting sees the real
  client IP; see README.
