import { describe, expect, it } from 'vitest';
import { initialKeyboard, revealScroll, trackKeyboard, type ViewportSample } from './keyboard';

const idle: ViewportSample = { width: 390, layoutHeight: 800, visualHeight: 800, offsetTop: 0, scale: 1, editing: false };
const after = (...samples: ViewportSample[]) => samples.reduce(trackKeyboard, initialKeyboard).state;

describe('keyboard tracking', () => {
  it('opens on iOS, where only the visual viewport shrinks', () => {
    const typing = { ...idle, editing: true, visualHeight: 460, offsetTop: 40 };
    expect(after(idle, typing)).toEqual({ kind: 'open', fit: { top: 40, height: 460 } });
  });

  it('opens on Android, where the layout viewport shrinks too', () => {
    const typing = { ...idle, editing: true, layoutHeight: 480, visualHeight: 480 };
    expect(after(idle, typing)).toEqual({ kind: 'open', fit: { top: 0, height: 480 } });
  });

  it('closes when the viewport grows back, even with the field still focused', () => {
    const typing = { ...idle, editing: true, layoutHeight: 480, visualHeight: 480 };
    expect(after(idle, typing, { ...idle, editing: true })).toEqual({ kind: 'closed' });
  });

  it('stays closed without a focused field, e.g. iOS reporting a short viewport afterwards', () => {
    expect(after(idle, { ...idle, visualHeight: 732 })).toEqual({ kind: 'closed' });
    expect(after(idle, { ...idle, visualHeight: 460 })).toEqual({ kind: 'closed' });
  });

  it('ignores the small changes of browser toolbars', () => {
    expect(after(idle, { ...idle, editing: true, layoutHeight: 720, visualHeight: 720 })).toEqual({ kind: 'closed' });
  });

  it('leaves the layout alone while pinch-zoomed', () => {
    expect(after(idle, { ...idle, editing: true, visualHeight: 230, scale: 2 })).toEqual({ kind: 'open', fit: null });
    expect(after(idle, { ...idle, editing: true, visualHeight: 400, scale: 2 })).toEqual({ kind: 'closed' });
  });

  it('forgets the tallest height when the width changes (rotation)', () => {
    const landscape = { ...idle, width: 800, layoutHeight: 390, visualHeight: 390, editing: true };
    expect(after(idle, landscape)).toEqual({ kind: 'closed' });
  });
});

describe('reveal scroll', () => {
  const view = { top: 0, bottom: 400 };

  it('does nothing when field and group are visible', () => {
    expect(revealScroll(view, { top: 100, bottom: 150 }, { top: 80, bottom: 380 })).toBe(0);
  });

  it('scrolls down until the group fits', () => {
    expect(revealScroll(view, { top: 300, bottom: 350 }, { top: 200, bottom: 460 })).toBe(68);
  });

  it('never pushes the field out of the top to show the group', () => {
    expect(revealScroll(view, { top: 50, bottom: 100 }, { top: 40, bottom: 900 })).toBe(42);
  });

  it('shows a field below the fold without a group', () => {
    expect(revealScroll(view, { top: 500, bottom: 550 }, null)).toBe(158);
  });

  it('scrolls back up to a field above the view', () => {
    expect(revealScroll(view, { top: -60, bottom: -10 }, null)).toBe(-68);
  });
});
