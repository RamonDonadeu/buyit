# Mobile design review

Date: 2026-12-04. Method: the `mobile-design-review` skill, on the web build with the focus style
(LC-10) and keyboard handling (LC-11) in place, against a local API with the real catalog. Chromium
(Pixel 7 emulation) at 360 x 740 and 320 x 640, WebKit (iPhone 13 emulation) at 390 x 844, with
long names, a 30 item list, doubled text size, and loading, empty, error and offline states forced.
Targets, contrast, roles and focus were measured in the page, not judged by eye.

Screenshots: [360 px screens](design-review/screens-360.jpg),
[320 px](design-review/narrow-320.jpg), [large text, dialog and toast](design-review/large-text-and-overlays.jpg),
[states](design-review/states.jpg), [more states](design-review/other-states.jpg),
[long list and safe areas](design-review/safe-area.jpg).

## Findings

| Id | Priority | Screen | Problem and evidence | Standard | Fix | Task |
|---|---|---|---|---|---|---|
| F-01 | High | All (web) | Safe area insets are always 0 in the PWA: `expo-router`'s web `SafeAreaProvider` provides zero insets (`node_modules/expo-router/build/SafeAreaProvider.js`) while `index.html` uses `viewport-fit=cover`. With a 47/34 px inset emulated, header padding stays 10 px, tab bar padding 0, tab labels end 8 px above the bottom edge ([safe-area](design-review/safe-area.jpg)) | Apple HIG Layout; Android edge-to-edge | Provide real insets on web | LC-14 |
| F-02 | High | Bottom tabs (native) | `tabBarStyle.height: 64` (`src/app/(tabs)/_layout.tsx`) is used as the total height and the bottom inset is still added as padding, leaving about 24 px for the tabs on an iPhone | Apple HIG Tab bars | Height = content + inset | LC-14 |
| F-03 | High | Lista, filters, Perfil, dialog | Checkboxes, filter chips and diet radios expose no checked state on web (`aria-checked` null): react-native-web ignores `accessibilityState` | WCAG 4.1.2 | `aria-checked` and friends | LC-15 |
| F-04 | High | All | Many controls are focusable `div`s without a role: avatar, back, list chips, quick add, item name, stepper, "Añadir", dialog and banner buttons | WCAG 4.1.2 | Roles and labels | LC-15 |
| F-05 | Medium | All | Toast and join result are not announced; the dialog has no name; no headings; every page is titled with the app name | WCAG 4.1.3, 1.3.1, 2.4.2 | Live regions, names, headings, titles | LC-15 |
| F-06 | High | All | `faint` 2.35:1 (inactive tabs, placeholders, checked items), `accent` 2.6:1 (store name, avatar initial), `muted` on `bg` 4.35:1, header subtitle 4.08:1 | WCAG 1.4.3, 1.4.11 | Adjust tokens | LC-16 |
| F-07 | High | All | Targets under 44 px: favourite star and delete list 24 x 24, back 26 x 28, item checkbox 28 x 28, item name 19 px high, switches 40 x 20, auth link 20 px, banner close 20 x 23, chips 34, stepper and "Añadir" 36, avatar 38 | Apple 44 pt, Android 48 dp, WCAG 2.5.8 | Larger hit areas | LC-17 |
| F-08 | High | Perfil | With the households request failing, group and members vanish with no message or retry; a failed "Generar código" does nothing at all; results are small grey captions ([more states](design-review/other-states.jpg)) | `docs/STATE_MACHINES.md`; Apple HIG Feedback; WCAG 3.3.1 | Failure state, busy and error feedback | LC-18 |
| F-09 | Medium | All | The floating install notice covers the Lista totals, rows, the offline screen's second action and dialog backgrounds; toasts stack on it; it shows on login and offline ([states](design-review/states.jpg)) | WCAG 2.4.11; Apple HIG Feedback | Do not float over content | LC-19 |
| F-10 | Medium | Tabs, product rows, Lista, Perfil | At 200% text tab labels are cut and rows unreadable; at 320 px product names break mid-word and a long member name overflows its card ([320 px](design-review/narrow-320.jpg), [large text](design-review/large-text-and-overlays.jpg)) | WCAG 1.4.4, 1.4.10 | Flexible heights and rows, truncation | LC-20 |
| F-11 | Medium | Dialogs | Browser or Android back with a dialog open leaves the screen instead of closing it (Escape works) | Android back behaviour | Dialog takes part in history | LC-21 |
| F-12 | Medium | Unknown URL | Default router page: black, English, with "Sitemap" ([more states](design-review/other-states.jpg)) | Consistency; Spanish copy | `+not-found.tsx` | LC-21 |
| F-13 | Medium | Lista, product rows | The trash at quantity 1 removes at once (30 to 29 items), with no message or undo | Apple HIG Feedback, Alerts | Undo | LC-22 |
| F-14 | Low | Launch | Blank page while fonts load and the session is restored (`src/app/_layout.tsx`) | Apple HIG Loading | Logo and spinner | LC-23 |
| F-15 | Low | Lista, toast, rows | Animations ignore reduced motion (`qty-stepper.tsx`, `toast.tsx`, `product-row.tsx`) | WCAG 2.3.3 | Respect the setting | LC-23 |
| F-16 | Low | Native | `app.json` declares automatic appearance with a light-only theme | Consistency | `userInterfaceStyle: light` | LC-23 |
| F-17 | Low | PWA, native | Portrait is locked in the manifest and `app.json` | WCAG 1.3.4 | Allow rotation or justify | LC-23 |
| F-18 | Low | Perfil | Switches show a teal thumb on web, off the palette | Consistency | Set the web thumb colour | LC-23 |
| F-19 | Low | Buscar, Ofertas, Google button | 11 px text; the Google button ignores the theme and has no pressed state (`google-button.tsx`) | `mobile-ui` type scale and states | 12 px minimum; restyle | LC-23 |
| F-20 | Low | Buscar | "desliza = ★" is cryptic and Ofertas has no hint | Apple HIG Gestures | Reword or drop | LC-23 |

## Coverage

| Screen or component | Findings |
|---|---|
| Login, registration | F-01, F-06, F-07, F-09 |
| Lista | F-03, F-04, F-06, F-07, F-09, F-10, F-13, F-15 |
| Buscar | F-03, F-06, F-07, F-10, F-19, F-20 |
| Ofertas | F-03, F-06, F-07, F-19 |
| Menú, Recetas | Placeholders; only the shared F-01, F-06, F-07, F-09 |
| Perfil / household | F-03, F-07, F-08, F-10, F-18 |
| Category list and detail | F-03, F-04, F-07 |
| Offline screen | F-06, F-07, F-09 |
| App header | F-01, F-06, F-07 |
| Bottom tabs | F-01, F-02, F-06, F-10 |
| Dialogs | F-03, F-05, F-11 |
| Toasts | F-05, F-09, F-15 |
| Install banner | F-07, F-09 |

## What holds up

- No page scrolls sideways at 320 px.
- Keyboard walk: every stop shows a focus indicator; Escape closes dialogs.
- Lista, Buscar and the category list have an error state with *Reintentar*; offline keeps the session.
- Back still works after reloading a pushed screen.
- Product lists are virtualised and paged; images load into fixed boxes.

## Already tracked elsewhere (not filed again)

- Registration errors next to their field, confirmation fields: LC-6.
- The previous app name still shown everywhere: LC-5.
- Items without a picture not aligned with the others: LC-8.
- Manual refresh and polling: LC-2. Offline changes: LC-3.
- "leche" listing "Arroz con leche" first: LC-13.

## Only a real phone can confirm

- Keyboard behaviour of LC-11 on iPhone Safari, the iPhone home screen app, Android Chrome and the
  installed Android app: what stays visible, and that closing it leaves no gap.
- No zoom on focus in iOS, and password managers offering to fill and save.
- Safe areas (F-01) around the notch, home indicator and gesture bar.
- Install flow, update banner, haptics, swipe feel and scrolling performance.
- VoiceOver and TalkBack.
- The native builds: they bundle, but were not run on a device or simulator.
