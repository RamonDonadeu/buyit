# State machines

Every piece of state with more than two meaningful phases is modelled explicitly: a discriminated
union of states, a pure transition function, and tests. Rules:

- **No boolean soup.** If two flags (`loading`, `error`, `null` meaning "not loaded" *and* "failed")
  describe one thing, they become one union. Impossible combinations must be unrepresentable.
- **Failure is a state, not an empty value.** "No results", "no more pages" and "the request failed"
  are different states with different UI (the last one always offers *Reintentar*).
- **Offline is not logged out.** Network failures never end a session or wipe local data.
- **Stale responses are dropped.** Async machines tag each request with a `requestId`; a response for
  an older request is ignored, so slow answers can't overwrite newer ones.
- **Pure first.** Transition functions live in `apps/mobile/src/lib/machines/*.ts` (no React, no
  React Native) and are unit-tested with `npm test -w apps/mobile`. Hooks/components only dispatch.

## App (apps/mobile)

| Machine | States | Code | Tests |
|---|---|---|---|
| Session | `restoring` → `signedIn` / `signedOut` / `unreachable` | `lib/machines/session.ts`, used by `lib/auth.tsx`, `ui/offline-screen.tsx` | `session.test.ts` |
| Paged product list | `loadingFirst`, `ready`, `loadingMore`, `exhausted`, `failed(first\|more)` | `lib/machines/paged-list.ts`, used by `ui/product-feed.tsx` (Buscar, Ofertas, Categorías) | `paged-list.test.ts` |
| Resource (one request) | `loading`, `ready`, `reloading`, `failed` | `lib/machines/resource.ts` + `lib/use-resource.ts`, used by the Categorías and recipe screens | `resource.test.ts` |
| Recipe save | `editing` → `saving` → `saved` / `failed(offline\|gone\|rejected\|photo\|photoRejected)` → `saving` (the two photo failures leave the recipe saved) | `lib/machines/recipe-form.ts`, used by `app/receta/editar.tsx` | `recipe-form.test.ts` |
| Lists load | `loading` → `ready` / `failed` (a later poll failure keeps `ready`) | `ListsStatus` in `lib/list-store.tsx`, used by `app/(tabs)/index.tsx` | — |
| Polling (active list, all lists) | `waiting` → `loading` → `overdue`; `hidden` while the page or app is in the background | `lib/machines/polling.ts` + `lib/poller.ts`, used by `lib/list-store.tsx` | `polling.test.ts`, `poller.test.ts` |
| Lista dialog | `none` / `deleteList` / `bulk(restore\|clear)` (one at a time) | `ListDialog` in `app/(tabs)/index.tsx` | — |
| Sending reviewed ingredients | `idle` → `sending` → `sent` / `failed` → `sending` (same batch id while the content is the same) | `lib/machines/review.ts`, used by `ui/ingredient-review.tsx` | `review.test.ts` |
| Weekly menu panel | `none` / `add(date, meal)` / `diners(date, meal)` / `entry` (one at a time; the week itself is a Resource) | `Panel` in `app/(tabs)/menu.tsx`, calendar in `lib/machines/week.ts` | `week.test.ts` |
| Copying the previous week | `idle` → (`choosing` → `confirming`) → `copying` → `idle` / `failed` → `copying` | `lib/machines/copy-week.ts`, used by `ui/copy-week.tsx` | `copy-week.test.ts` |
| Web app install | `unsupported`, `waiting` → `available` → `prompting` → `installed`; `iosManual` | `lib/machines/pwa.ts`, used by `lib/pwa.tsx`, `ui/pwa-banner.tsx` | `pwa.test.ts` |
| Web app update | `current` → `available` → `applying` (reload) | same | `pwa.test.ts` |
| On-screen keyboard (web) | `closed` ⇄ `open` (with the area left to the app, none while pinch-zoomed) | `lib/machines/keyboard.ts`, used by `lib/keyboard.web.ts` | `keyboard.test.ts` |

### Session
```
restoring ──RESTORED──▶ signedIn ──SIGNED_OUT / EXPIRED──▶ signedOut ──SIGNED_IN──▶ signedIn
    │  └──NO_SESSION──────────────────────────────────────▶ signedOut
    └──UNREACHABLE──▶ unreachable ──RETRY──▶ restoring
                          ├──RESTORED / NO_SESSION──▶ signedIn / signedOut   (a late answer)
                          └──SIGNED_OUT──▶ signedOut        ("Entrar con otra cuenta")
```
`api.restore()` returns `{kind: 'restored' | 'none' | 'unreachable'}`. Only a 4xx from
`/auth/refresh` (other than 408/429) means "none" and deletes the saved token; network errors, 5xx,
408 and 429 mean "unreachable" and keep it. Mid-session, `authed()` refreshes on a 401 and only
dispatches `EXPIRED` when the server rejects the refresh. If the saved token changed while the
refresh was in flight (another tab rotated it), it tries again with the new one (up to 5 tokens), and it
only ever deletes the token that was rejected. After 20 s without an answer, reads and the
app start get `unreachable`, while changes keep waiting. The refresh stays the only one in flight and its late answer is saved, because the
server has usually rotated the token by then. It is cancelled only after 150 s of a working connection.

### Paged list
```
loadingFirst ──PAGE──▶ ready ⇄ loadingMore      ready ──(no next page)──▶ exhausted
     └──FAIL──▶ failed(first) ──RETRY──▶ loadingFirst
loadingMore ──FAIL──▶ failed(more) ──RETRY──▶ loadingMore   (loaded items stay on screen)
any ──RESET──▶ loadingFirst   (previous results stay visible until the new first page arrives)
```

### Web app (PWA)
```
waiting ──PROMPT_READY──▶ available ──PROMPT──▶ prompting ──ACCEPTED──▶ installed
   ▲                                                └──REJECTED──▶ waiting   (a prompt is single-use)
waiting and iosManual: no prompt, the UI shows manual "Añadir a pantalla de inicio" instructions
current ──UPDATE_READY──▶ available ──APPLY──▶ applying
```
The service worker only caches the app shell (never `/api`), so offline the app opens and the
session machine goes to `unreachable` as usual: offline still never logs the user out. A new
deploy waits until the user taps *Actualizar*; then every open tab reloads on the new version.
Hiding the install hint is a plain per-device flag, not a state.

## API (apps/api)

| Machine | States | Code | Tests |
|---|---|---|---|
| Catalog refresh run | `running` → `succeeded` / `partial` / `failed` / `interrupted` | `ingest_runs` table, `src/ingest/run.rs`; `GET /ingest/runs` | `tests/ingest_runs.rs` |
| Scheduler | idle ⇄ running; a tick while running is skipped | `src/ingest/schedule.rs`, `Refresher` in `src/ingest/mod.rs` | `schedule.rs` (unit tests) |
| Refresh token | active → revoked (rotation / logout) or expired; a rotated token (`replaced_at`) is accepted again for 60 s | `refresh_tokens` (`revoked_at`, `expires_at`), `src/auth/service.rs` | `tests/auth.rs` |
| Household invite | valid → expired (7 days) | `household_invites.expires_at` | `tests/lists.rs` |
| List item | to buy ⇄ in cart (`checked`) → removed | `list_items.checked` | `tests/lists.rs` |

`succeeded` = every store refreshed; `partial` = some failed (`results[].error` says why);
`failed` = none did, or the run crashed. On startup the API closes its own scheduled runs left
`running` as `interrupted` (manual CLI runs only after 6 h, since they live in another process).

## Deliberately not machines

Two-state UI flags that can't contradict anything else stay as plain `useState`: the confirm
dialog's `busy` / "no volver a mostrar", the login form's `busy` / `error`, the toast, the swipe
gesture and the quantity stepper animation. The optimistic sync queue in `lib/list-store.tsx`
(`pending` / `seq` / `realIds`) is an ordering mechanism rather than user-visible phases; it is
documented in place.
