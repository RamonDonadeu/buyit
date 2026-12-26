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
| Session | `restoring` → (`resumed` →) `signedIn` / `signedOut` / `unreachable` | `lib/machines/session.ts`, used by `lib/auth.tsx`, `ui/offline-screen.tsx` | `session.test.ts` |
| Paged product list | `loadingFirst`, `ready`, `loadingMore`, `exhausted`, `failed(first\|more)` | `lib/machines/paged-list.ts`, used by `ui/product-feed.tsx` (Buscar, Ofertas, Categorías) | `paged-list.test.ts` |
| Resource (one request) | `loading`, `ready`, `reloading`, `failed` | `lib/machines/resource.ts` + `lib/use-resource.ts`, used by the Categorías and recipe screens | `resource.test.ts` |
| Recipe save | `editing` → `saving` → `saved` / `failed(offline\|gone\|rejected\|photo\|photoRejected)` → `saving` (the two photo failures leave the recipe saved) | `lib/machines/recipe-form.ts`, used by `app/receta/editar.tsx` | `recipe-form.test.ts` |
| Lists load, and items of the active list | `loading` → (`kept` ⇄ `stale` →) `ready` / `failed` (a later poll failure keeps `ready`) | `lib/machines/list-load.ts`, used by `lib/list-store.tsx`, `app/(tabs)/index.tsx`, `ui/stale-notice.tsx` | `list-load.test.ts` |
| Polling (active list, all lists) | `waiting` → `loading` → `overdue`; `hidden` while the page or app is in the background | `lib/machines/polling.ts` + `lib/poller.ts`, used by `lib/list-store.tsx` | `polling.test.ts`, `poller.test.ts` |
| Changes to the lists | `waiting` → `open` → `closed` (signed out or another account) | `lib/machines/edit-queue.ts`, used by `lib/list-store.tsx` | `edit-queue.test.ts` |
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
    ├──KEPT──▶ resumed ──RESTORED──▶ signedIn      resumed ──NO_SESSION / EXPIRED / SIGNED_OUT──▶ signedOut
    └──UNREACHABLE──▶ unreachable ──RETRY──▶ restoring
                          ├──RESTORED / NO_SESSION──▶ signedIn / signedOut   (a late answer)
                          └──SIGNED_OUT──▶ signedOut        ("Entrar con otra cuenta")
```
`api.restore()` returns `{kind: 'restored' | 'none' | 'unreachable'}`. Only a 4xx from
`/auth/refresh` (other than 408/429) means "none" and deletes the saved token; network errors, 5xx,
408 and 429 mean "unreachable" and keep it. Mid-session, `authed()` refreshes on a 401 and only
dispatches `EXPIRED` when the server rejects the refresh.

There is one refresh in flight for everyone, and it outlives its callers: after 20 s without an answer,
reads and the app start get `unreachable` while changes keep waiting, and the late answer is saved and
moves the session on by itself, because the server has usually rotated the token by then. It is
cancelled only after 150 s of a working connection, checked against `/health`; time offline or asleep
does not count. If another tab saves a different token meanwhile, that one is used instead (up to 5
tokens), and if it signs out the answer is dropped. Only the token that was rejected is ever deleted.

### Opening with what the device kept (web)
The web app does not wait for the network to show the list: `lib/kept.ts` keeps the last user and the
last list the server sent (`keptUser`, `keptList` in localStorage), and the app opens with them while it
asks the server. Native keeps nothing (SecureStore is for small values) and starts from the server.
- **Session.** `resumed` has a user the server has not confirmed yet. Every request asks for the
  confirmation first, so being offline leaves it in `resumed` and the next poll tries again. While
  changes wait the items are not polled, so a poll of its own asks for it, also with the app hidden.
- **Privacy.** The kept user is saved with the refresh token of the same session and only read with
  that token; the list is only read by that user. Both are erased on sign out, when the server rejects
  the session and when another account signs in. A refresh or a list answered after signing out, here
  or in another tab, is not saved.
- **Data.** Only answers of the server are kept, never local changes. The copy is read before the first
  request, so it cannot cover a newer answer. Changes made while `resumed` wait in memory
  (`lib/machines/edit-queue.ts`) and are sent once, in order, when the session is confirmed. They are
  lost if the app is closed before: `ui/stale-notice.tsx` says so from the first one. Actions that
  name no items (*Vaciar carrito*, *Devolver todo*, deleting a list) need the items `ready`, since
  they would affect some the user has not seen.
- **Unknown is not empty.** The items of a list that is not the kept one are `loading` or `failed`.
  Corrupt data, another version of it or a full storage read as "nothing kept".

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
session machine goes to `resumed`, or `unreachable` with nothing kept: offline still never logs the
user out. The shell always comes from the cache, with the scripts of its own build. Each load looks for
a new deploy, which installs in the background and waits until the user taps *Actualizar* (then every
open tab reloads on the new version) or until every tab is closed.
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
gesture and the quantity stepper animation. The optimistic sync in `lib/list-store.tsx`
(`seq` / `realIds` / `left`) is an ordering mechanism rather than user-visible phases; it is
documented in place.
