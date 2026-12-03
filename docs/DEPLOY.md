# Deploying to Dokploy

Production runs at **https://buyit.radoca.xyz** as a Dokploy *Compose* service
(project **Cesta**, environment `production`) built from `docker-compose.prod.yml`.

## Stack

| Service | Image / build | Role |
|---------|---------------|------|
| `db`  | `postgres:17`, named volume `pgdata` | Database. No published ports; only reachable inside the stack. |
| `api` | `apps/api/Dockerfile` (context: repo root) | API on port 3000. Runs migrations on start; the first catalog ingest runs automatically when the catalog is empty. |
| `web` | `deploy/web/Dockerfile` (context: repo root) | Expo web export (`npm run build:web`, built with `EXPO_PUBLIC_API_URL=/api`) served by nginx on port 80. |

Request flow:

```
browser ──HTTPS──> Traefik (Dokploy, Let's Encrypt) ──> web:80 (nginx)
                                                          ├─ /api/*  → cesta-api:3000 (prefix stripped)
                                                          └─ /*      → static files, SPA fallback to index.html
```

- Only `web` joins the external `dokploy-network` (Dokploy's convention for compose domains).
  `db` and `api` stay on the stack's private network.
- nginx reaches the API through the network alias `cesta-api`, not the service name: the shared
  `dokploy-network` can hold other stacks' containers called `api`, `backend`, and so on.
- Traefik strips client-sent `X-Forwarded-*` headers, so nginx takes the client IP from
  `X-Forwarded-For` (trusting only private ranges) and sends the API a single-hop
  `X-Forwarded-For`/`X-Real-IP` plus `X-Forwarded-Proto`/`X-Forwarded-Host`. The API runs with
  `TRUST_PROXY=1`, so rate limits key on the real client IP.
- Caching: `index.html`, the service worker and the web manifest are `no-cache`; content-hashed
  files under `/_expo/` and `/assets/` are cached for a year (`immutable`); API responses are
  `no-store`.

## Environment (Dokploy → Cesta → compose → Environment)

Dokploy writes these to `.env` next to the compose file; never commit real values.

| Variable | Required | Notes |
|----------|----------|-------|
| `POSTGRES_PASSWORD` | yes | Random, URL-safe (it is embedded in `DATABASE_URL`). Changing it later does not change the password of an existing volume. |
| `JWT_SECRET` | yes | Long random string (at least 32 chars). |
| `CORS_ORIGINS` | no | Defaults to `https://buyit.radoca.xyz`. |
| `GOOGLE_CLIENT_IDS` | no | OAuth client IDs accepted by the API; empty disables Google sign-in. |
| `EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID` | no | Baked into the web build; needs a redeploy to change. |
| `INGEST_CRON`, `INGEST_TZ`, `MERCADONA_WAREHOUSE` | no | Defaults: `0 6 * * *`, `Europe/Madrid`, `mad1`. |
| `LOG_LEVEL` | no | `debug`, `info` (default), `warn` or `error`. |

`TRUST_PROXY` is fixed to `1` in `docker-compose.prod.yml` (nginx is the only proxy the API
sees). Only variables listed under `services.api.environment` reach the API container.

## Dokploy service settings

- Source: GitHub provider, repository `RamonDonadeu/buyit`, branch `main`.
- Compose path: `./docker-compose.prod.yml`, type `docker-compose`.
- Domain: `buyit.radoca.xyz`, service `web`, port `80`, path `/`, HTTPS with Let's Encrypt.
- Auto deploy: off until the first deployment is healthy, then optional.

## First deployment

1. DNS: create an `A` record `buyit.radoca.xyz → 85.31.239.72` at the DNS host of `radoca.xyz`
   and wait until it resolves (Let's Encrypt validates over HTTP).
2. Push the repository to GitHub as `RamonDonadeu/buyit` and grant the Dokploy GitHub app
   access to it (GitHub → Settings → Applications → the Dokploy app → Repository access).
3. In Dokploy, check the compose service's provider settings (repository, branch, compose path).
4. Deploy. The first start runs migrations and then the initial catalog ingest (several minutes);
   watch it in the `api` logs.
5. Verify: `https://buyit.radoca.xyz/` loads the app and `https://buyit.radoca.xyz/api/health`
   returns OK.

## Operations

- Logs: Dokploy → compose → Logs (pick `api`, `web` or `db`).
- Backups: the data lives in the `pgdata` volume. Configure a volume backup in Dokploy, or dump
  manually: `docker exec <db container> pg_dump -U cesta cesta > cesta.sql`.
- Redeploying rebuilds `api` and `web`; `db` keeps its volume.

## Local check of the production stack

```bash
POSTGRES_PASSWORD=x JWT_SECRET=y docker compose -f docker-compose.prod.yml config --quiet
```

Running it locally needs the external network first: `docker network create dokploy-network`.
