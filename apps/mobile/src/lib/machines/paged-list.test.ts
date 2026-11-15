import { describe, expect, it } from 'vitest';
import { initialPaged, offsetToLoad, pagedReducer, type PagedEvent, type PagedState } from './paged-list';

type S = PagedState<string>;
const run = (events: PagedEvent<string>[], from: S = initialPaged<string>()) => events.reduce(pagedReducer, from);

describe('paged list machine', () => {
  it('loads the first page, then more, until exhausted', () => {
    let s = run([{ type: 'RESET', requestId: 1 }, { type: 'PAGE', requestId: 1, items: ['a', 'b'], nextOffset: 2 }]);
    expect(s).toMatchObject({ phase: 'ready', items: ['a', 'b'], nextOffset: 2, generation: 1 });
    expect(offsetToLoad(s, 'more')).toBe(2);

    s = run([{ type: 'LOAD_MORE', requestId: 2 }, { type: 'PAGE', requestId: 2, items: ['c'], nextOffset: null }], s);
    expect(s).toMatchObject({ phase: 'exhausted', items: ['a', 'b', 'c'], nextOffset: null });
    expect(offsetToLoad(s, 'more')).toBeNull();
    expect(pagedReducer(s, { type: 'LOAD_MORE', requestId: 3 })).toBe(s);
  });

  it('reports a failed first page as an error, not as "no results"', () => {
    const s = run([{ type: 'RESET', requestId: 1 }, { type: 'FAIL', requestId: 1 }]);
    expect(s).toMatchObject({ phase: 'failed', failedOn: 'first', items: [] });
    expect(offsetToLoad(s, 'retry')).toBe(0);
    const retried = run([{ type: 'RETRY', requestId: 2 }, { type: 'PAGE', requestId: 2, items: ['a'], nextOffset: null }], s);
    expect(retried).toMatchObject({ phase: 'exhausted', items: ['a'] });
  });

  it('keeps loaded items when loading more fails, and retries from the same offset', () => {
    let s = run([
      { type: 'RESET', requestId: 1 },
      { type: 'PAGE', requestId: 1, items: ['a'], nextOffset: 30 },
      { type: 'LOAD_MORE', requestId: 2 },
      { type: 'FAIL', requestId: 2 },
    ]);
    expect(s).toMatchObject({ phase: 'failed', failedOn: 'more', items: ['a'], nextOffset: 30 });
    expect(offsetToLoad(s, 'retry')).toBe(30);
    s = run([{ type: 'RETRY', requestId: 3 }, { type: 'PAGE', requestId: 3, items: ['b'], nextOffset: null }], s);
    expect(s).toMatchObject({ phase: 'exhausted', items: ['a', 'b'] });
  });

  it('ignores responses from an older search', () => {
    const s = run([
      { type: 'RESET', requestId: 1 },
      { type: 'RESET', requestId: 2 }, // user kept typing
      { type: 'PAGE', requestId: 1, items: ['old'], nextOffset: null },
      { type: 'FAIL', requestId: 1 },
    ]);
    expect(s).toMatchObject({ phase: 'loadingFirst', items: [], requestId: 2, generation: 0 });
  });

  it('keeps showing the previous results while a new search loads, then replaces them', () => {
    let s = run([{ type: 'RESET', requestId: 1 }, { type: 'PAGE', requestId: 1, items: ['leche'], nextOffset: null }]);
    s = pagedReducer(s, { type: 'RESET', requestId: 2 });
    expect(s).toMatchObject({ phase: 'loadingFirst', items: ['leche'], generation: 1 });
    expect(pagedReducer(s, { type: 'PAGE', requestId: 2, items: ['pan'], nextOffset: null })).toMatchObject({
      items: ['pan'],
      generation: 2,
    });
    // A failed new search must not leave the old search's results on screen.
    expect(pagedReducer(s, { type: 'FAIL', requestId: 2 })).toMatchObject({ phase: 'failed', items: [] });
  });

  it('does not start a second load while one is running', () => {
    const s = run([{ type: 'RESET', requestId: 1 }]);
    expect(offsetToLoad(s, 'more')).toBeNull();
    expect(pagedReducer(s, { type: 'LOAD_MORE', requestId: 2 })).toBe(s);
    expect(pagedReducer(s, { type: 'RETRY', requestId: 2 })).toBe(s);
  });
});
