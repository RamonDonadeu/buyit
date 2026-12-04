# Forms and the on-screen keyboard

## Text fields

- Font size **16 px or more** on every input. Smaller text makes Safari on iPhone zoom the page on
  focus. This is long-standing observed behaviour with no official WebKit page
  (https://css-tricks.com/?p=339455). Never "fix" it by disabling user zoom in the viewport meta
  (WCAG 1.4.4).
- Height 48 or more.
- One shared focus style for every field, drawn around the **whole** field (icons and buttons
  included) following its radius. The browser's own outline on the inner `<input>` is only removed
  when that replacement exists. Focus must stay visible with a keyboard, with **3:1** contrast
  against the unfocused state and without moving the layout (WCAG 2.4.7, 1.4.11, 2.4.13).
- Every field has a name that does not vanish while typing: a visible label, or at least
  `accessibilityLabel`/`aria-label`. A placeholder alone is not a label (WCAG 3.3.2; Apple HIG Text
  fields).
- Offer a clear button on search fields (Apple HIG Text fields).
- Errors are text, next to the field, and say how to fix it (WCAG 3.3.1). Do not flag a field before
  the user has left it or submitted (Apple HIG Text fields: validate on blur).

## Keyboard type, return key, autofill

| Field | Props |
|---|---|
| Email | `keyboardType="email-address"`, `autoCapitalize="none"`, `autoCorrect={false}`, `autoComplete="email"` |
| Current password | `secureTextEntry`, `autoComplete="current-password"` |
| New password | `secureTextEntry`, `autoComplete="new-password"` |
| Person name | `autoComplete="name"`, `autoCapitalize="words"` |
| Search | `returnKeyType="search"`, `autoCorrect={false}` |
| Invite code | `autoCapitalize="characters"`, `autoCorrect={false}`, `autoComplete="off"` |

- Set `returnKeyType`: `next` on every field but the last, then `go`, `done`, `send` or `search`
  (Apple HIG Virtual keyboards;
  https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Global_attributes/enterkeyhint).
- `next` moves focus to the following field without closing the keyboard. react-native-web only
  honours `blurOnSubmit={false}` for that.
- Never block paste or password managers (WCAG 3.3.8 Accessible Authentication).
- Password fields offer a show/hide button with a Spanish accessible label, which does not steal
  focus from the field.

### Password managers on web

Browsers may require, to offer filling and saving
(https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Attributes/autocomplete,
https://web.dev/articles/sign-in-form-best-practices,
https://www.chromium.org/developers/design-documents/create-amazing-password-forms/):

- each sign-in or sign-up in its own `<form>` with a submit button;
- stable `id`/`name` on the inputs;
- the `autocomplete` tokens above, with the email also usable as the user name.

react-native-web renders no `<form>` and does not forward a `name` prop, so this needs a web
specific wrapper. `autocomplete="off"` does not stop password managers.

## Keeping content above the keyboard

With the keyboard open, the focused field and the primary action must be visible or reachable by
scrolling, and closing it must leave no gap, offset or stuck scroll (Android layout basics:
https://developer.android.com/design/ui/mobile/guides/layout-and-content/layout-basics;
WCAG 2.4.11).

The platforms differ:

| | Android Chrome / installed | iOS Safari / home screen |
|---|---|---|
| Default | Only the **visual** viewport shrinks (https://developer.chrome.com/blog/viewport-resize-behavior) | Same: the layout viewport and `innerHeight` do not change |
| `interactive-widget=resizes-content` in the viewport meta | Supported since Chrome 108; the layout shrinks with the keyboard | Do not rely on it: only in recent betas and reported broken (https://bugs.webkit.org/show_bug.cgi?id=332686) |
| `visualViewport` API | Works | Works, but a home screen app can keep reporting a height about 68 px short **after** the keyboard closes (https://bugs.webkit.org/show_bug.cgi?id=322900) |
| VirtualKeyboard API | Works | Not implemented (https://bugs.webkit.org/show_bug.cgi?id=230225) |

So: use the viewport meta for Android, `visualViewport` for iOS, and apply a `visualViewport` height
only **while a text field is focused**, restoring the normal layout on blur. iOS may also pan the
visual viewport (`offsetTop`) to reveal a field: reset or compensate it.

Native: `KeyboardAvoidingView` or scroll insets; `keyboardShouldPersistTaps="handled"` on scrollers
holding inputs or their buttons, so the first tap is not swallowed by closing the keyboard.
Result lists use `keyboardDismissMode="on-drag"` and stay scrollable with the keyboard open.

### Use what the app already has

| Need | Use |
|---|---|
| A text field | `TextField` (`ui/text-field.tsx`), never a bare `TextInput` |
| Keyboard follows the screen | Nothing to do: native has one `KeyboardAvoidingView` in the root layout, web has `useViewportKeyboard()` (`lib/keyboard.web.ts`) mounted there. Do not nest another |
| React to the keyboard (hide a logo, a footer) | `useKeyboardOpen()` (`lib/keyboard`) |
| Keep a field and its button visible together | Spread `keyboardGroup` on the `View` around both |
| A button pressed while typing (show password, add) | Spread `keepKeyboard` on it |
| Fields submitted together, autofill | `Form` (`ui/form`), calling `ref.current.submit()` from the button and the last field |
| A scroller with inputs or their buttons | `keyboardShouldPersistTaps="handled"` |

A desktop browser in a phone-sized window shows **no** keyboard: emulate it (shrink the viewport for
Android; replace `window.visualViewport` for iOS) and say what still needs a real device.
