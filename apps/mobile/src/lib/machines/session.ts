import type { User } from '../api';

/**
 * Session lifecycle.
 *
 *   restoring ──RESTORED──▶ signedIn ──SIGNED_OUT / EXPIRED──▶ signedOut
 *       │  │ └──NO_SESSION──────────────────────────────────▶ signedOut ──SIGNED_IN──▶ signedIn
 *       │  └────KEPT──▶ resumed ──RESTORED──▶ signedIn
 *       │                  └──NO_SESSION / EXPIRED / SIGNED_OUT──▶ signedOut
 *       └──UNREACHABLE──▶ unreachable ──RETRY──▶ restoring
 *                              ├──RESTORED──▶ signedIn      (a late answer)
 *                              └──SIGNED_OUT / EXPIRED──▶ signedOut   ("use another account")
 *
 * "resumed" is the last known user of the saved session, shown while the server has not confirmed it
 * yet. Being offline leaves it there: every request asks the server again (see authed in lib/api.ts).
 * "unreachable" exists so that being offline is never mistaken for being logged out: the saved
 * session is kept and the user can retry instead of being sent to the login screen.
 */
export type SessionState =
  | { status: 'restoring' }
  | { status: 'resumed'; user: User }
  | { status: 'signedIn'; user: User }
  | { status: 'signedOut' }
  | { status: 'unreachable' };

export type SessionEvent =
  | { type: 'KEPT'; user: User }
  | { type: 'RESTORED'; user: User }
  | { type: 'NO_SESSION' }
  | { type: 'UNREACHABLE' }
  | { type: 'RETRY' }
  | { type: 'SIGNED_IN'; user: User }
  | { type: 'SIGNED_OUT' }
  | { type: 'EXPIRED' };

export const initialSession: SessionState = { status: 'restoring' };

/** Pure transition function. Events that make no sense in a state leave it unchanged. */
export function sessionReducer(state: SessionState, event: SessionEvent): SessionState {
  switch (event.type) {
    case 'KEPT':
      return state.status === 'restoring' ? { status: 'resumed', user: event.user } : state;
    case 'RESTORED':
      // From "unreachable" too: the answer to a refresh that was given up on can still arrive.
      if (state.status === 'restoring' || state.status === 'resumed' || state.status === 'unreachable') {
        return { status: 'signedIn', user: event.user };
      }
      // Another tab signed in with another account: this session is theirs now.
      return state.status === 'signedIn' && state.user.id !== event.user.id
        ? { status: 'signedIn', user: event.user }
        : state;
    case 'NO_SESSION':
      return state.status === 'restoring' || state.status === 'resumed' ? { status: 'signedOut' } : state;
    case 'UNREACHABLE':
      return state.status === 'restoring' ? { status: 'unreachable' } : state;
    case 'RETRY':
      return state.status === 'unreachable' ? { status: 'restoring' } : state;
    case 'SIGNED_IN':
      // Signing in (login, register, Google) is valid from anywhere except mid-restore.
      return state.status === 'restoring' ? state : { status: 'signedIn', user: event.user };
    case 'SIGNED_OUT':
      return { status: 'signedOut' };
    case 'EXPIRED':
      return state.status === 'signedIn' || state.status === 'resumed' || state.status === 'unreachable'
        ? { status: 'signedOut' }
        : state;
  }
}

/** Result of trying to resume the saved session (see api.restore). */
export type RestoreOutcome =
  | { kind: 'restored'; user: User }
  | { kind: 'none' } // no saved session, or the server rejected it
  | { kind: 'unreachable' }; // could not ask the server (offline / server down): keep the session

/**
 * The server rejected the refresh token we sent. Another tab or window sharing the same storage may
 * have rotated it in the meantime: if a different token is saved now, try that one before giving up.
 */
export function refreshRejected(sent: string, stored: string | null): 'retry' | 'signOut' {
  return stored !== null && stored !== sent ? 'retry' : 'signOut';
}

export function restoreEvent(outcome: RestoreOutcome): SessionEvent {
  switch (outcome.kind) {
    case 'restored':
      return { type: 'RESTORED', user: outcome.user };
    case 'none':
      return { type: 'NO_SESSION' };
    case 'unreachable':
      return { type: 'UNREACHABLE' };
  }
}
