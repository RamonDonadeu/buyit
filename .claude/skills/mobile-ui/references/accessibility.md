# Accessibility

Target: WCAG 2.2 level AA (https://www.w3.org/TR/WCAG22/), plus the platform guidance below.

## Contrast

| What | Minimum | Source |
|---|---|---|
| Text, including placeholders and inactive tab labels | 4.5:1 | WCAG 1.4.3 |
| Large text (24 px, or 18.5 px bold, and above) | 3:1 | WCAG 1.4.3 |
| Icons that carry meaning, control borders needed to find a control, focus indicators | 3:1 | WCAG 1.4.11 |

Measured on the current theme (compute new pairs, do not judge by eye):

| Token | On `surface` | On `bg` | Use for text? |
|---|---|---|---|
| `text` | 15.9 | 14.5 | Yes |
| `primaryDark` | 9.2 | 8.4 | Yes |
| `primary` | 5.3 | 4.8 | Yes |
| `danger` | 5.2 | 4.7 | Yes |
| `muted` | 4.8 | 4.35 | On `surface` yes; on `bg` only large text |
| `faint` | 2.35 | 2.1 | **No** |
| `accent` | 2.6 | 2.4 | **No**; white on `accent` is 2.6 too |

Never convey information by colour alone (WCAG 1.4.1; Apple HIG Accessibility).

## Names, roles, states

- Every control without visible text has `accessibilityLabel` in Spanish.
- Give a role: `accessibilityRole="button" | "checkbox" | "radio" | "link"`.
- **react-native-web ignores `accessibilityState`.** Pass `aria-checked`, `aria-selected`,
  `aria-disabled`, `aria-expanded` (React Native supports these props on native too).
- Changes announced without moving focus (toast, inline error, loading failure) use
  `accessibilityLiveRegion`/`aria-live` or `role="alert"` (WCAG 4.1.3).
- Decorative graphics are hidden with `aria-hidden`.

## Text size

- Body text 15 to 16; captions 13; nothing meaningful below **12** (Android: body never below 12 sp;
  Apple: iOS default 17 pt, minimum 11 pt).
- Do not set `allowFontScaling={false}`. Layouts must survive **200%** text without losing content
  or function (WCAG 1.4.4; Apple HIG Accessibility).
- Prefer wrapping to truncation; avoid light font weights (Apple HIG Typography).

## Motion

- Animation is never the only way to convey something, and frequent actions get little or none
  (Apple HIG Motion).
- Respect reduced motion: skip bouncy or large movement when
  `AccessibilityInfo.isReduceMotionEnabled()` (it follows `prefers-reduced-motion` on web) is true
  (Apple HIG Accessibility; WCAG 2.3.3).

## Keyboard and orientation

- Everything is operable with a keyboard on web, in a logical order, with a visible focus indicator
  that nothing covers completely (WCAG 2.1.1, 2.4.7, 2.4.11).
- Do not rely on a locked orientation for the layout to work (WCAG 1.3.4).
