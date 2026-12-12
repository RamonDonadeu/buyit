# Buy It

App móvil (Expo / React Native, también web) + API propia (Rust: axum + Postgres).

```
apps/api      Backend (Rust): auth (email + Google), catálogo, ingestores de supermercados
apps/mobile   App Expo (iOS / Android / web)
docs/ROADMAP.md  Fases y notas
```

## Arranque en local

```bash
cp apps/api/.env.example apps/api/.env       # y pon un JWT_SECRET largo
docker compose up -d                         # Postgres + API en http://localhost:3000
docker compose exec api listacompra-api ingest all   # primera descarga de Mercadona, Consum y Dia (~15 min)
npm run mobile                               # app (Expo)
```

El API aplica las migraciones al arrancar. Si el catálogo está vacío (primer despliegue) y la
actualización automática no está desactivada, lanza él solo la primera descarga en segundo plano.

Con Rust instalado también se puede arrancar sin Docker (solo Postgres en Docker):

```bash
docker compose up -d db
cd apps/api && cargo run -- serve            # lee apps/api/.env
```

## Comandos del API

El binario `listacompra-api` (en la imagen Docker: `docker compose exec api listacompra-api …`):

- `serve` — migra y sirve el API (por defecto)
- `migrate` — solo aplica migraciones
- `ingest all` (o `ingest mercadona`, `ingest consum`, `ingest dia`; opcional: zona de precios de Mercadona, p. ej. `ingest mercadona bcn1`)
- `categories` — recalcula el árbol común de categorías y los filtros de dieta
- `healthcheck` — comprueba `GET /health` (lo usa el `HEALTHCHECK` de la imagen)

## Actualización de catálogos

El API descarga de nuevo los catálogos de todos los supermercados **cada día a las 06:00**
(hora de Madrid), mientras esté encendido. Se configura en `apps/api/.env`:

- `INGEST_CRON=0 6 * * *` — diaria. Semanal (lunes): `0 6 * * 1`. Desactivar: `off` (también
  desactiva la primera descarga automática con el catálogo vacío).
- `INGEST_TZ=Europe/Madrid`
- `INGEST_TRACKED_CRON=off` — extra refresh of only the prices of products in use (lists,
  favorites, recipe choices), one request per product; e.g. `0 13,19 * * *`. CLI:
  `listacompra-api ingest all --tracked`.

Si una descarga sigue en marcha cuando toca la siguiente, esa se salta. Si un supermercado
falla (por ejemplo, porque cambió su web), los demás se actualizan igualmente y queda en el log.
A mano: `listacompra-api ingest all`.

En un móvil real, define `EXPO_PUBLIC_API_URL` (por ejemplo `http://IP-DE-TU-PC:3000`).

## Fotos de recetas

Se guardan como archivos en `PHOTOS_DIR` (volumen `photos` en Docker); la base de datos solo guarda
el nombre. Copias de seguridad y restauración: `docs/DEPLOY.md`.

## Logs

El API escribe una línea JSON por evento en stdout (`time`, `level`, `msg` y campos), con una
línea por petición. Nivel con `LOG_LEVEL` (`debug` | `info` | `warn` | `error`; por defecto `info`).

## Producción detrás de proxies

El límite de peticiones de login/registro va por IP del cliente. Detrás de proxies (Traefik →
nginx → API) hay que decirle al API en cuáles confiar para leer `X-Forwarded-For`, con
`TRUST_PROXY`:

- vacío (por defecto): se usa la IP de la conexión (sin proxy delante);
- un número, p. ej. `TRUST_PROXY=2`: hay exactamente esos proxies delante;
- redes, p. ej. `TRUST_PROXY=172.16.0.0/12,10.0.0.0/8`: se confía en los proxies con esas IPs.

La cadena se lee de derecha a izquierda y se para en el primer salto no fiable, así que un
`X-Forwarded-For` inventado por el cliente no cuela. Cada proxy debe **añadir** la IP que ve
(nginx: `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`).

## Login con Google

Crea credenciales OAuth en Google Cloud (web / Android / iOS), pon los IDs en
`GOOGLE_CLIENT_IDS` del API y en `EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID`,
`EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID`, `EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID` de la app.
Sin ellos, el botón de Google no aparece.
