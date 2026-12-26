import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, type ReactNode } from 'react';
import { api, setSessionListener, type Session, type User } from './api';
import { initialSession, restoreEvent, sessionReducer, type SessionState } from './machines/session';

interface AuthState {
  /** Explicit session state; see machines/session.ts for the transitions. */
  status: SessionState['status'];
  /** The signed-in user, or the last known one while the session is "resumed" (null otherwise). */
  user: User | null;
  /** True while there is no known user yet and the saved session is being resumed. */
  loading: boolean;
  /** From "unreachable": try to resume the saved session again. */
  retry: () => void;
  signIn: typeof api.login;
  signUp: typeof api.register;
  signInWithGoogle: typeof api.google;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, dispatch] = useReducer(sessionReducer, initialSession);

  useEffect(() => {
    setSessionListener({
      // Every refresh ends here, also one whose callers gave up long ago.
      expired: () => dispatch({ type: 'EXPIRED' }),
      restored: (user) => dispatch({ type: 'RESTORED', user }),
    });
    return () => setSessionListener(null);
  }, []);

  // Runs at startup and after each RETRY (both enter "restoring"), and once more when it opened with
  // the kept user ("resumed"), to confirm the session.
  useEffect(() => {
    if (session.status !== 'restoring' && session.status !== 'resumed') return;
    let current = true;
    const resume = async () => {
      const user = session.status === 'restoring' ? await api.keptUser() : null;
      if (!current) return;
      if (user) return dispatch({ type: 'KEPT', user });
      const r = await api.restore();
      if (!current) return;
      dispatch(restoreEvent(r.kind === 'restored' ? { kind: 'restored', user: r.session.user } : r));
    };
    resume();
    return () => {
      current = false;
    };
  }, [session.status]);

  const wrap = useCallback(
    <A extends unknown[]>(fn: (...a: A) => Promise<Session>) =>
      async (...a: A) => {
        const s = await fn(...a);
        dispatch({ type: 'SIGNED_IN', user: s.user });
        return s;
      },
    [],
  );

  const value = useMemo<AuthState>(
    () => ({
      status: session.status,
      user: session.status === 'signedIn' || session.status === 'resumed' ? session.user : null,
      loading: session.status === 'restoring',
      retry: () => dispatch({ type: 'RETRY' }),
      signIn: wrap(api.login),
      signUp: wrap(api.register),
      signInWithGoogle: wrap(api.google),
      signOut: async () => {
        await api.logout();
        dispatch({ type: 'SIGNED_OUT' });
      },
    }),
    [session, wrap],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
