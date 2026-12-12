# Buy It design overview

A shared shopping list app for households in Spain (brand "Cesta"): lists, product search across
supermarket catalogs, offers, recipes, a weekly menu and estimated costs. Used mainly as a PWA on
phones; also a native Expo build.

## Pillars
- Mobile-first: every visible change is designed for a narrow phone first.
- Real supermarket products and prices, refreshed automatically.
- Failure is its own state with a retry; offline never logs the user out.

## Current design
- Households share lists, recipes and a weekly menu; favorites are per user.
- Search over every ingested store with filters, offers tab, shared category tree, diet flags.
- Recipes map generic ingredients to catalog products in the household's preferred store
  (`apps/api/src/matching`), then go to the list with a review step.
- Product and planning notes: `docs/ROADMAP.md`.

## Architecture
- `apps/api`: Rust (axum + sqlx + Postgres). `apps/mobile`: Expo / React Native (also web).
- Supermarket ingestors in `apps/api/src/ingest/`, one per store, implementing `StoreSource`:
  Mercadona and Consum (JSON APIs), Dia (JSON embedded in category pages).
- Full catalog refresh daily (`INGEST_CRON`); optional tracked refresh of only the products in use
  (`INGEST_TRACKED_CRON`, `ingest --tracked`). Both recorded in `ingest_runs` (`mode`).
- Data sourcing policy: public, anonymous endpoints only, honest user agent with a contact URL,
  no anti-bot bypass. See the 2026-12-12 log entry.

## Out of scope
- Bypassing supermarket bot protection (Cloudflare, Akamai) with stealth browsers or spoofing.

## Open questions
- How to cover Carrefour and Alcampo: Awin affiliate feed, an agreement with the store, or a paid
  scraper limited to tracked products.
- Consum's robots.txt disallows the `/api/` path its ingestor uses.

## Decision log
See `log/`, newest last. Recent ones that shape the current design:
- [Supermarket data sourcing](log/2026-12-12-supermarket-data-sourcing.md)
