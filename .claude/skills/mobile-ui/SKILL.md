---
name: mobile-ui
description: >-
  Mobile-first design and usability rules for this app. Use it for ANY change that a user can see
  or touch in apps/mobile: a screen, component, style, layout, colour, icon, text field, form,
  button, list, dialog, toast, banner, navigation, animation, loading/empty/error/offline state,
  the web manifest, index.html or the service worker. Use it even when the request does not mention
  design, mobile or accessibility ("add a button", "fix this spacing", "new screen"), and before
  writing the code, not after.
---

# Mobile-first UI

The app is used mainly on phones, as an installed web app (PWA) or in the browser, on **iPhone
(Safari / home screen) and Android (Chrome / installed)**. Those are the primary targets. The native
Expo build must keep compiling and behaving. Desktop only has to not look broken.

Design for a narrow portrait phone held in one hand, in a supermarket, with patchy coverage. Then
let wider screens inherit it (content is capped with `maxWidth` and centred).

## Read these when they apply

| Touching | Read |
|---|---|
| Any text field, form, search box or the keyboard | [references/forms-and-keyboard.md](references/forms-and-keyboard.md) |
| Colour, text, icons, controls, motion, screen readers | [references/accessibility.md](references/accessibility.md) |
| Viewport, safe areas, manifest, install, service worker, iOS vs Android | [references/pwa.md](references/pwa.md) |
| Before saying a UI change is done (always) | [references/verification.md](references/verification.md) |

Every rule cites its source. "Project" means it is a decision for this app, not an external
standard. Re-check the source before relaxing a rule: browser behaviour in particular moves fast.

## Layout and reach

- Nothing may need horizontal page scrolling at **320 CSS px** wide (WCAG 2.2 1.4.10 Reflow).
  Horizontal scrollers are only for chip rows.
- Primary and frequent actions go in the lower two thirds of the screen or in the list itself, where
  a thumb reaches. Avoid adding frequent actions to the top header (Project; Android notes that
  top-bar destinations force the user to reach:
  https://developer.android.com/design/ui/mobile/guides/layout-and-content/layout-and-nav-patterns.md.txt).
- Backgrounds draw edge to edge; text and controls stay inside the safe area. Use
  `useSafeAreaInsets()` for anything pinned to an edge (Apple HIG Layout; Android edge-to-edge:
  https://developer.android.com/design/ui/mobile/guides/layout-and-content/edge-to-edge.md.txt).
  A screen without the tab bar adds `insets.bottom` to the end of its scroller (see
  `ProductFeed`'s `bottomInset`).
- Never put a tap or drag target under the system gesture areas at the screen edges or bottom (same
  Android source).
- Cap content width (`maxWidth: 720`, forms `440`) and centre it, as existing screens do (Project).
- Rows must grow with their text: no fixed `height` on anything that holds wrapping text; use
  `minHeight` (Apple HIG Typography: layouts adapt to all text sizes).

## Touch

- Touch target **at least 48 x 48** for anything new or restyled; never below **44 x 44**
  (Android 48 dp: https://developer.android.com/guide/topics/ui/accessibility/apps; Apple 44 x 44 pt:
  https://developer.apple.com/design/human-interface-guidelines/buttons; WCAG 2.2 floor is 24 x 24,
  2.5.8).
- **`hitSlop` does nothing on web.** react-native-web's `Pressable` ignores it. Reach the size with
  real `width`/`height`/`minHeight` or padding; keep the visual small with an inner `View` if needed.
- Leave **8 or more** between neighbouring targets
  (https://support.google.com/accessibility/android/answer/7101858).
- Every `Pressable` shows pressed feedback through `style={({ pressed }) => ...}` (opacity and/or a
  slight scale), as `QtyStepper` and `Chip` do (Project; Apple HIG Buttons).
- Act on press release (`onPress`), never on `onPressIn` (WCAG 2.5.2 Pointer Cancellation).
- Haptics: call `tap()` from `src/ui/qty-stepper.tsx` for discrete actions (add, check, toggle). It
  is a no-op on web. Haptics only complement visible feedback and are never the only signal
  (Apple HIG Playing haptics).
- Every gesture has a visible control doing the same thing, as swipe-to-favourite has the star
  (WCAG 2.5.1 and 2.5.7; Apple HIG Gestures).
- At most one or two prominent (filled) buttons per view. A destructive action is never styled as
  the safe default (Apple HIG Buttons).

## States

Follow `docs/STATE_MACHINES.md`: a multi-phase state is a union plus a pure reducer with a test.
Every data-driven view designs all of these:

| State | Rule |
|---|---|
| Loading | Show something at once; keep previous content while reloading (Apple HIG Loading) |
| Empty | `EmptyState` with a next action when there is one |
| Error | Its own state, never an empty list, always with `RetryButton` |
| Offline | Never signs the user out or clears the screen |
| Busy action | Button shows a spinner and is disabled; no double submission |
| Disabled | Visibly different and explained if the reason is not obvious |
| Pressed | See Touch |
| Focused | See forms reference; never remove a focus indicator without replacing it (WCAG 2.4.7) |

## Navigation and overlays

- Bottom tabs are navigation only, never actions; keep **3 to 5** with a one-word label and an icon,
  never hidden or disabled (Apple HIG Tab bars; Android navigation bar). Add a screen to the stack
  instead of a sixth tab.
- Every pushed screen has a visible back button that also works after a reload (see `AppHeader`).
  The Android back gesture and browser back must leave dialogs and screens in a sensible state.
- Use `ConfirmDialog` for confirmations (`Alert.alert` does nothing on web). Confirm only what is
  destructive or hard to undo; "Cancelar" is on the leading side, the action on the trailing side
  with a one or two word verb (Apple HIG Alerts).
- One modal at a time (Apple HIG Sheets).
- Toasts (`useToast`) are only for non-essential confirmation. Anything the user must act on stays on
  screen until dismissed (WCAG 2.2.1; Apple HIG Accessibility: avoid time-boxed UI).
- Floating elements (toast, banners) sit above the tab bar and safe area and never cover the focused
  field (WCAG 2.4.11).

## Perceived performance

- Long or unbounded lists use `FlatList`/`SectionList`, with `memo` rows and stable keys.
- Page remote lists (see `ProductFeed`: 30 per page) and keep loaded items on screen if a later page
  fails.
- Update the UI optimistically for list edits; report failures with a toast.
- Images use `expo-image` with a fixed box and background so nothing jumps while loading.
- Debounce search-as-you-type (250 ms today) and drop stale responses.
- Animations are short, use `transform`/`opacity`, and use the native driver off web.

## Design system

- Colours, fonts, radii and shadow come from `src/ui/theme.ts`. Add a token instead of writing a new
  hex value in a component.
- Text uses `Txt` (React Native does not inherit fonts).
- Reuse before creating: `AppHeader`, `SearchBox`, `ProductFeed`, `ProductRow`, `QtyStepper`,
  `Chip`/`StoreChips`, `EmptyState`, `RetryButton`, `ConfirmDialog`, `useToast`, all in `src/ui/`.
- A pattern used twice becomes a shared component or hook in `src/ui/`.
- UI copy is **Spanish** (informal "tú"); code, identifiers and comments are English.

## Do not break native

- `apps/mobile/AGENTS.md`: read the versioned Expo docs before using an Expo or React Native API.
- Web-only APIs (`window`, `document`, `visualViewport`) live behind `Platform.OS === 'web'` or in a
  `.web.tsx` file with a native sibling.
- `public/index.html` and CSS-only fixes do not reach native: give native its own handling.
