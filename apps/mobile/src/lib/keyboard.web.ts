import { useEffect, useSyncExternalStore } from 'react';
import { initialKeyboard, revealScroll, trackKeyboard, type KeyboardState } from './machines/keyboard';

let tracker = initialKeyboard;
const listeners = new Set<() => void>();

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const isOpen = () => tracker.state.kind === 'open';

export const useKeyboardOpen = (): boolean => useSyncExternalStore(subscribe, isOpen, () => false);

export const keyboardGroup: object = { dataSet: { keyboardGroup: 'true' } };

export const keepKeyboard: object = { onMouseDown: (e: { preventDefault: () => void }) => e.preventDefault() };

const NOT_TYPED = new Set(['button', 'checkbox', 'color', 'file', 'image', 'radio', 'range', 'reset', 'submit']);

function isTextField(el: Element | null): el is HTMLElement {
  if (el instanceof HTMLTextAreaElement) return true;
  return el instanceof HTMLInputElement && !NOT_TYPED.has(el.type);
}

function scrollParent(el: HTMLElement): HTMLElement | null {
  for (let node = el.parentElement; node; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node);
    if ((overflowY === 'auto' || overflowY === 'scroll') && node.scrollHeight > node.clientHeight) return node;
  }
  return null;
}

function revealFocused() {
  const field = document.activeElement;
  if (!isTextField(field)) return;
  const scroller = scrollParent(field);
  if (!scroller) return;
  const group = field.closest('[data-keyboard-group]');
  const delta = revealScroll(scroller.getBoundingClientRect(), field.getBoundingClientRect(), group?.getBoundingClientRect() ?? null);
  if (delta) scroller.scrollTop += delta;
}

function fitRoot(root: HTMLElement, state: KeyboardState) {
  const fit = state.kind === 'open' ? state.fit : null;
  root.style.position = fit ? 'relative' : '';
  root.style.top = fit ? `${fit.top}px` : '';
  root.style.height = fit ? `${fit.height}px` : '';
}

// The screens re-render when the keyboard opens (logo, header and tab bar go): reveal after that.
const SETTLE_MS = 120;
// A tap on a button blurs the field before its click: the layout must not move in between.
const BLUR_MS = 150;

/**
 * Web: keeps the app inside the area the keyboard leaves free and the focused field in view.
 * Android shrinks the layout by itself (interactive-widget in index.html); iOS only shrinks the
 * visual viewport, so the root is resized to it. Mount once.
 */
export function useViewportKeyboard(): void {
  useEffect(() => {
    const viewport = window.visualViewport;
    const root = document.getElementById('root');
    if (!viewport || !root || !window.matchMedia('(pointer: coarse)').matches) return;

    let reveal: ReturnType<typeof setTimeout> | undefined;
    let blur: ReturnType<typeof setTimeout> | undefined;
    const revealSoon = () => {
      clearTimeout(reveal);
      reveal = setTimeout(revealFocused, SETTLE_MS);
    };

    const update = () => {
      const before = tracker.state;
      tracker = trackKeyboard(tracker, {
        width: window.innerWidth,
        layoutHeight: window.innerHeight,
        visualHeight: viewport.height,
        offsetTop: viewport.offsetTop,
        scale: viewport.scale,
        editing: isTextField(document.activeElement),
      });
      const after = tracker.state;
      fitRoot(root, after);
      if (before.kind !== after.kind) {
        // iOS pans the page to the field and can leave it there after the keyboard is gone.
        if (viewport.scale <= 1.01) window.scrollTo(0, 0);
        listeners.forEach((listener) => listener());
      }
      const height = (s: KeyboardState) => (s.kind === 'open' ? s.fit?.height : undefined);
      if (after.kind === 'open' && (before.kind !== 'open' || height(before) !== height(after))) revealSoon();
    };

    const onFocus = () => {
      clearTimeout(blur);
      update();
      if (isOpen()) revealSoon();
    };
    const onBlur = () => {
      clearTimeout(blur);
      blur = setTimeout(update, BLUR_MS);
    };

    update();
    viewport.addEventListener('resize', update);
    viewport.addEventListener('scroll', update);
    document.addEventListener('focusin', onFocus);
    document.addEventListener('focusout', onBlur);
    return () => {
      clearTimeout(reveal);
      clearTimeout(blur);
      viewport.removeEventListener('resize', update);
      viewport.removeEventListener('scroll', update);
      document.removeEventListener('focusin', onFocus);
      document.removeEventListener('focusout', onBlur);
      tracker = initialKeyboard;
      fitRoot(root, tracker.state);
    };
  }, []);
}
