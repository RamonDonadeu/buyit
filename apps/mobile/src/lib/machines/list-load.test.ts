import { describe, expect, it } from 'vitest';
import { isKnown, listLoadReducer, type ListLoad, type ListLoadEvent } from './list-load';

const run = (events: ListLoadEvent['type'][], from: ListLoad = 'loading') =>
  events.reduce((s, type) => listLoadReducer(s, { type }), from);

describe('list load machine', () => {
  it('works as before without a kept copy', () => {
    expect(run(['LOADED'])).toBe('ready');
    expect(run(['FAILED'])).toBe('failed');
    expect(run(['FAILED', 'RETRY'])).toBe('loading');
  });

  it('shows the kept copy until the server answers', () => {
    expect(run(['KEPT'])).toBe('kept');
    expect(run(['KEPT', 'LOADED'])).toBe('ready');
  });

  it('keeps the copy on screen, but says so, when the server cannot be reached', () => {
    expect(run(['KEPT', 'FAILED'])).toBe('stale');
    expect(run(['KEPT', 'FAILED', 'FAILED'])).toBe('stale');
    expect(run(['KEPT', 'FAILED', 'RETRY'])).toBe('kept');
    expect(run(['KEPT', 'FAILED', 'LOADED'])).toBe('ready');
  });

  it('never goes back from server data to the kept copy or to a failure', () => {
    expect(run(['LOADED', 'KEPT'])).toBe('ready');
    expect(run(['LOADED', 'FAILED'])).toBe('ready');
    expect(run(['LOADED', 'RETRY'])).toBe('ready');
  });

  it('starts over for another list, whose items are unknown', () => {
    expect(run(['LOADED', 'RESET'])).toBe('loading');
    expect(run(['KEPT', 'RESET', 'FAILED'])).toBe('failed');
  });

  it('tells unknown from known', () => {
    expect((['loading', 'failed'] as const).some(isKnown)).toBe(false);
    expect((['kept', 'stale', 'ready'] as const).every(isKnown)).toBe(true);
  });
});
