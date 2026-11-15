/**
 * One request's result (Categorías tree, list load…).
 *
 *   loading ──LOADED──▶ ready ──RELOAD──▶ reloading ──LOADED──▶ ready
 *      └──FAILED──▶ failed ──RELOAD──▶ loading            └──FAILED──▶ ready (keeps the last data)
 *
 * "failed" is only reached when there is nothing to show; a failed refresh keeps the previous data
 * on screen instead of replacing it with an error. Responses for an older request are ignored.
 */
export type Resource<T> =
  | { status: 'loading'; requestId: number }
  | { status: 'ready'; data: T; requestId: number }
  | { status: 'reloading'; data: T; requestId: number }
  | { status: 'failed'; requestId: number };

export type ResourceEvent<T> =
  | { type: 'RELOAD'; requestId: number }
  | { type: 'LOADED'; requestId: number; data: T }
  | { type: 'FAILED'; requestId: number };

export const initialResource = <T>(): Resource<T> => ({ status: 'loading', requestId: 0 });

export function resourceReducer<T>(state: Resource<T>, event: ResourceEvent<T>): Resource<T> {
  switch (event.type) {
    case 'RELOAD':
      return state.status === 'ready' || state.status === 'reloading'
        ? { status: 'reloading', data: state.data, requestId: event.requestId }
        : { status: 'loading', requestId: event.requestId };
    case 'LOADED':
      if (event.requestId !== state.requestId) return state;
      return { status: 'ready', data: event.data, requestId: state.requestId };
    case 'FAILED':
      if (event.requestId !== state.requestId) return state;
      return state.status === 'reloading'
        ? { status: 'ready', data: state.data, requestId: state.requestId }
        : { status: 'failed', requestId: state.requestId };
  }
}

/** The data to show, if any (ready or refreshing in the background). */
export const resourceData = <T>(r: Resource<T>): T | undefined =>
  r.status === 'ready' || r.status === 'reloading' ? r.data : undefined;
