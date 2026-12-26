/**
 * Loading something the device may already have a kept copy of. Used twice by lib/list-store.tsx:
 * for the user's lists and for the items of the active one.
 *
 *   loading ──KEPT──▶ kept ──LOADED──▶ ready          any ──RESET──▶ loading   (another list)
 *      │               └──FAILED──▶ stale ──RETRY──▶ kept
 *      ├──LOADED──▶ ready
 *      └──FAILED──▶ failed ──RETRY──▶ loading
 *
 * "kept" shows the copy while the server is asked; "stale" is the same copy after the server could
 * not be reached (it offers Reintentar). A later LOADED always wins. Once ready, a failed background
 * refresh changes nothing.
 */
export type ListLoad = 'loading' | 'kept' | 'stale' | 'ready' | 'failed';

export type ListLoadEvent = { type: 'KEPT' | 'LOADED' | 'FAILED' | 'RETRY' | 'RESET' };

export function listLoadReducer(state: ListLoad, event: ListLoadEvent): ListLoad {
  switch (event.type) {
    case 'KEPT':
      return state === 'loading' ? 'kept' : state;
    case 'LOADED':
      return 'ready';
    case 'FAILED':
      if (state === 'loading') return 'failed';
      return state === 'kept' ? 'stale' : state;
    case 'RETRY':
      if (state === 'failed') return 'loading';
      return state === 'stale' ? 'kept' : state;
    case 'RESET':
      return 'loading';
  }
}

/** There is something to show, confirmed by the server or not. */
export const isKnown = (s: ListLoad) => s !== 'loading' && s !== 'failed';
