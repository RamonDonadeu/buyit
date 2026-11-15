# Lista de la compra

App móvil (Expo / React Native, también web) + API propia (Fastify + Postgres).

```
apps/api      Backend: auth (email + Google), catálogo, ingestores de supermercados
apps/mobile   App Expo (iOS / Android / web)
docs/ROADMAP.md  Fases y notas
```

## Arranque en local

```bash
docker compose up -d                         # Postgres
cp apps/api/.env.example apps/api/.env       # y pon un JWT_SECRET largo
npm run db:migrate -w apps/api               # crea las tablas
npm run api                                  # API en http://localhost:3000
npm run ingest:all -w apps/api               # primera descarga de Mercadona y Consum (~10 min)
npm run mobile                               # app (Expo)
```

## Actualización de catálogos

El API descarga de nuevo los catálogos de todos los supermercados **cada día a las 06:00**
(hora de Madrid), mientras esté encendido. Se configura en `apps/api/.env`:

- `INGEST_CRON=0 6 * * *` — diaria. Semanal (lunes): `0 6 * * 1`. Desactivar: `off`.
- `INGEST_TZ=Europe/Madrid`

Si una descarga sigue en marcha cuando toca la siguiente, esa se salta. Si un supermercado
falla (por ejemplo, porque cambió su web), los demás se actualizan igualmente y queda en el log.
A mano: `npm run ingest:all -w apps/api` (o `ingest:mercadona`, `ingest:consum`).

En un móvil real, define `EXPO_PUBLIC_API_URL` (por ejemplo `http://IP-DE-TU-PC:3000`).

## Login con Google

Crea credenciales OAuth en Google Cloud (web / Android / iOS), pon los IDs en
`GOOGLE_CLIENT_IDS` del API y en `EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID`,
`EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID`, `EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID` de la app.
Sin ellos, el botón de Google no aparece.
