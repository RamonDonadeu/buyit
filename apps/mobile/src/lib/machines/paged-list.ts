/**
 * Infinite-scroll list fed page by page (Buscar, Ofertas, Categorías).
 *
 *   loadingFirst ──PAGE──▶ ready ⇄(LOAD_MORE / PAGE)⇄ loadingMore
 *        │                  │ (no more pages)
 *        │                  ▼
 *        │               exhausted
 *        └──FAIL──▶ failed(first) ──RETRY──▶ loadingFirst
 *   loadingMore ──FAIL──▶ failed(more) ──RETRY──▶ loadingMore
 *   any ──RESET──▶ loadingFirst (new search). The previous results stay on screen until the new
 *   first page arrives (no flicker while typing); then `generation` is bumped so the list remounts
 *   at the top. If that first page fails, the stale results are dropped: they belong to another search.
 *
 * Every request carries the `requestId` it was started with; a response for an older request
 * (the user kept typing) is ignored, so results never arrive out of order.
 */
export type PagedPhase = 'loadingFirst' | 'ready' | 'loadingMore' | 'exhausted' | 'failed';

export interface PagedState<T> {
  phase: PagedPhase;
  items: T[];
  /** Offset of the next page, or null when there is none. */
  nextOffset: number | null;
  /** Which load failed, when phase is 'failed'. */
  failedOn: 'first' | 'more' | null;
  /** Id of the request whose response is awaited (stale responses are dropped). */
  requestId: number;
  /** Bumped when a new search's first page arrives, so the list remounts at the top. */
  generation: number;
}

export type PagedEvent<T> =
  | { type: 'RESET'; requestId: number }
  | { type: 'LOAD_MORE'; requestId: number }
  | { type: 'RETRY'; requestId: number }
  | { type: 'PAGE'; requestId: number; items: T[]; nextOffset: number | null }
  | { type: 'FAIL'; requestId: number };

export const initialPaged = <T>(): PagedState<T> => ({
  phase: 'loadingFirst',
  items: [],
  nextOffset: 0,
  failedOn: null,
  requestId: 0,
  generation: 0,
});

/** Offset to request for a load triggered from this state, or null if no load should start. */
export function offsetToLoad<T>(state: PagedState<T>, kind: 'more' | 'retry'): number | null {
  if (kind === 'more') return state.phase === 'ready' ? state.nextOffset : null;
  if (state.phase !== 'failed') return null;
  return state.failedOn === 'first' ? 0 : state.nextOffset;
}

export function pagedReducer<T>(state: PagedState<T>, event: PagedEvent<T>): PagedState<T> {
  switch (event.type) {
    case 'RESET':
      return { ...state, phase: 'loadingFirst', nextOffset: 0, failedOn: null, requestId: event.requestId };
    case 'LOAD_MORE':
      if (offsetToLoad(state, 'more') == null) return state;
      return { ...state, phase: 'loadingMore', requestId: event.requestId };
    case 'RETRY':
      if (state.phase !== 'failed') return state;
      return {
        ...state,
        phase: state.failedOn === 'first' ? 'loadingFirst' : 'loadingMore',
        failedOn: null,
        requestId: event.requestId,
      };
    case 'PAGE': {
      if (event.requestId !== state.requestId) return state; // stale response
      if (state.phase !== 'loadingFirst' && state.phase !== 'loadingMore') return state;
      const first = state.phase === 'loadingFirst';
      return {
        ...state,
        items: first ? event.items : [...state.items, ...event.items],
        generation: first ? state.generation + 1 : state.generation,
        nextOffset: event.nextOffset,
        phase: event.nextOffset == null ? 'exhausted' : 'ready',
        failedOn: null,
      };
    }
    case 'FAIL':
      if (event.requestId !== state.requestId) return state;
      if (state.phase !== 'loadingFirst' && state.phase !== 'loadingMore') return state;
      return state.phase === 'loadingFirst'
        ? { ...state, phase: 'failed', failedOn: 'first', items: [] }
        : { ...state, phase: 'failed', failedOn: 'more' };
  }
}
