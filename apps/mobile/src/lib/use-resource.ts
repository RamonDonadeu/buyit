import { useCallback, useEffect, useReducer, useRef } from 'react';
import { initialResource, resourceReducer, type Resource } from './machines/resource';

/**
 * Loads `fetch()` whenever `deps` change and exposes its explicit state
 * (loading / ready / reloading / failed — see machines/resource.ts) plus a `reload` for retry buttons.
 */
export function useResource<T>(fetch: () => Promise<T>, deps: unknown[]): [Resource<T>, () => void] {
  const [state, dispatch] = useReducer(resourceReducer<T>, undefined, () => initialResource<T>());
  const fetchRef = useRef(fetch);
  fetchRef.current = fetch;
  const req = useRef(0);

  const reload = useCallback(() => {
    const requestId = ++req.current;
    dispatch({ type: 'RELOAD', requestId });
    fetchRef
      .current()
      .then((data) => dispatch({ type: 'LOADED', requestId, data }))
      .catch(() => dispatch({ type: 'FAILED', requestId }));
  }, []);

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(reload, deps);

  return [state, reload];
}
