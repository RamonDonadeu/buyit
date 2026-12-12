# Supermarket data: public endpoints only, tracked refresh for costly stores

- Date: 2026-12-12
- Status: accepted
- Area: data

## Context
No Spanish supermarket sells API access. Catalogs come from the JSON or HTML their own web shops
use. Mercadona and Consum were already ingested daily; Dia, Carrefour and Alcampo answered 403.
Carrefour and Alcampo matter a lot to users.

## Decision
- Ingest only what a store serves to an anonymous visitor: no login, no browser impersonation,
  no anti-bot bypass (headless "stealth" browsers, proxy rotation, CAPTCHA solving). Identify as
  `listacompra-ingestor/0.1 (+repo URL)`, keep 250-600 ms between requests, one full run a day.
- Dia: its firewall accepts bot agents that carry a contact URL. Its robots.txt disallows the
  search API and pages past `pag-5`, so the ingestor reads the JSON embedded in category pages
  (max 100 products per category). No EAN; prices are the anonymous national ones.
- Tracked refresh: `StoreSource::fetch_products` refreshes only the prices of products in use
  (list items, favorites, ingredient choices), one request per product. Runs are recorded in
  `ingest_runs` with `mode = tracked`; scheduled with `INGEST_TRACKED_CRON` (off by default) or
  `ingest <store> --tracked`. It is the intended way to cover stores whose full catalog is too
  expensive to fetch daily (e.g. through a paid scraper or a slow source).
- Carrefour (Cloudflare challenge on every page) and Alcampo (product pages and API 403 for
  identified bots, though robots.txt allows them) are pending: first try official channels
  (Carrefour's Awin affiliate program may offer a product feed; ask Alcampo for access).

## Rejected alternatives
- Headless browser (Playwright/camoufox) to pass Cloudflare/Akamai: actively bypasses protection
  the store set up (the CJEU Ryanair ruling lets sites forbid scraping by contract), fragile, and
  heavy on the server.
- Paid scrapers (Apify) for full daily catalogs: about 100 USD/day for Carrefour + Alcampo.
  Acceptable only combined with the tracked refresh.
- Spoofing browser headers or TLS fingerprints to get past Dia/Alcampo firewalls.

## Consequences
- Consum's robots.txt disallows `/api/`, which its ingestor uses; kept for now, revisit if Consum
  objects or the app goes public.
- A Dia category with more than 100 products is cut short; the run logs a warning with the count.
- A source without `fetch_products` fails its tracked refresh with "cannot refresh single products".
