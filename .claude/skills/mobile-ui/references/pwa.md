# PWA on iPhone and Android

Files: `apps/mobile/public/index.html`, `public/manifest.webmanifest`,
`scripts/build-service-worker.mjs`, `src/lib/pwa.tsx`, `src/lib/machines/pwa.ts`,
`src/ui/pwa-banner.tsx`, `deploy/web/`.

## Viewport and safe areas

- Keep `width=device-width, initial-scale=1, viewport-fit=cover`. `viewport-fit=cover` lets the page
  draw under the notch, so everything pinned to an edge must add `env(safe-area-inset-*)` (through
  `useSafeAreaInsets()`) (https://webkit.org/blog/7929/designing-websites-for-iphone-x/).
- `expo-router` mounts a web `SafeAreaProvider` that always reports zero insets: the one in
  `src/app/_layout.tsx` provides the real ones and must stay above everything that reads them.
  Verify insets by measuring, not by reading the code; Chromium can emulate them
  (`Emulation.setSafeAreaInsetsOverride`).
- A custom tab bar `height` is the total height: add `insets.bottom` to `TAB_BAR_HEIGHT`.
- Never add `maximum-scale` or `user-scalable=no` (WCAG 1.4.4).
- The body does not scroll (`overflow: hidden`); each screen owns its scroller. Keep
  `overscroll-behavior: none` so pull gestures do not reload the app.
- Keyboard behaviour differs per platform: see `forms-and-keyboard.md`.

## iOS and Android differences

| | iOS (Safari / home screen) | Android (Chrome / installed) |
|---|---|---|
| Install | No prompt event: show the manual "Compartir → Añadir a pantalla de inicio" steps (`iosManual`) | `beforeinstallprompt`, captured in `index.html` before the bundle loads; it may never fire, so keep the manual fallback |
| Name and icon | `apple-mobile-web-app-title`, `apple-touch-icon` | Manifest `name`, `short_name`, `icons` (including maskable) |
| Updating a rename or icon | Needs reinstalling | Updates by itself, eventually |
| Back | No system back button when installed: every pushed screen needs a visible one | System back gesture and button map to browser history |
| Status bar | `apple-mobile-web-app-status-bar-style` | Manifest / meta `theme_color` |
| Every browser | All use WebKit: Chrome on iOS behaves like Safari for layout | Chromium |

Detect installed mode with `display-mode: standalone` or `navigator.standalone` (`standalone()` in
`lib/pwa.tsx`). Test both the tab and the installed app: iOS has bugs that only show in one.

## Service worker and offline

- It caches the app shell only, never `/api`: offline the app opens with
  the last list kept on the device (`src/lib/kept.ts`), or the offline state if there is none.
- A new deploy waits until the user taps "Actualizar" or closes every tab of the app. A UI fix is not on a phone until then; say so
  when asking the user to check it.
- New fonts or large assets must be considered in the precache list.
