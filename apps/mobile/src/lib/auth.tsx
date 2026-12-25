import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, type ReactNode } from 'react';
import { api, setOnSessionExpired, type RestoreResult, type Session, type User } from './api';
import { initialSession, restoreEvent, sessionReducer, type SessionState } from './machines/session';

interface AuthState {
  /** Explicit session state; see machines/session.ts for the transitions. */
  status: SessionState['status'];
  /** The signed-in user (null in every other state). */
  user: User | null;
  /** True while the saved session is being resumed. */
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
    // A refresh the server rejected (mid-session): back to login.
    setOnSessionExpired(() => dispatch({ type: 'EXPIRED' }));
    return () => setOnSessionExpired(null);
  }, []);

  // Runs at startup and after each RETRY (both enter "restoring").
  useEffect(() => {
    if (session.status !== 'restoring') return;
    const settle = (r: RestoreResult) =>
      dispatch(restoreEvent(r.kind === 'restored' ? { kind: 'restored', user: r.session.user } : r));
    // The first may give up on a slow answer; the second brings it, and the reducer drops repeats.
    api.restore().then(settle);
    api.refresh().then(settle);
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
      user: session.status === 'signedIn' ? session.user : null,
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
