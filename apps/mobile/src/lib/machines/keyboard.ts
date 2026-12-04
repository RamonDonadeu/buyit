/** What the browser reports about its viewport at one moment. */
export interface ViewportSample {
  width: number;
  /** `window.innerHeight`: iOS keeps it unchanged under the keyboard, Android shrinks it. */
  layoutHeight: number;
  visualHeight: number;
  offsetTop: number;
  scale: number;
  /** A text field has the focus, so a keyboard may be on screen. */
  editing: boolean;
}

export type KeyboardState =
  | { kind: 'closed' }
  /** `fit` is the area the app must occupy; null while the page is pinch-zoomed. */
  | { kind: 'open'; fit: { top: number; height: number } | null };

export interface KeyboardTracker {
  width: number;
  /** Tallest viewport seen at this width, i.e. the one without a keyboard. */
  tallest: number;
  state: KeyboardState;
}

// Browser toolbars collapsing and expanding change the height by less than any keyboard does.
const MIN_KEYBOARD_HEIGHT = 150;

export const initialKeyboard: KeyboardTracker = { width: 0, tallest: 0, state: { kind: 'closed' } };

export function trackKeyboard(prev: KeyboardTracker, s: ViewportSample): KeyboardTracker {
  const unzoomedHeight = s.visualHeight * s.scale;
  const tallest = Math.max(s.width === prev.width ? prev.tallest : 0, s.layoutHeight, unzoomedHeight);
  const open = s.editing && tallest - unzoomedHeight > MIN_KEYBOARD_HEIGHT;
  const state: KeyboardState = open
    ? { kind: 'open', fit: s.scale > 1.01 ? null : { top: s.offsetTop, height: s.visualHeight } }
    : { kind: 'closed' };
  return { width: s.width, tallest, state };
}

export interface Span {
  top: number;
  bottom: number;
}

/**
 * How far to scroll a container so the focused field is visible and, as far as the field allows,
 * the group it belongs to (up to its submit button).
 */
export function revealScroll(view: Span, field: Span, group: Span | null, margin = 8): number {
  const wanted = Math.max(0, (group ?? field).bottom + margin - view.bottom);
  const fieldAtTop = field.top - margin - view.top;
  return Math.min(wanted, fieldAtTop);
}
