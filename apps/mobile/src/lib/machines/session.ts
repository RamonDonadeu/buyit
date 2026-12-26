import type { User } from '../api';

/**
 * Session lifecycle.
 *
 *   restoring ──RESTORED──▶ signedIn ──SIGNED_OUT / EXPIRED──▶ signedOut
 *       │  └────NO_SESSION──────────────────────────────────▶ signedOut ──SIGNED_IN──▶ signedIn
 *       └──UNREACHABLE──▶ unreachable ──RETRY──▶ restoring
 *                              ├──RESTORED / NO_SESSION──▶ signedIn / signedOut   (a late answer)
 *                              └──SIGNED_OUT──▶ signedOut   ("use another account")
 *
 * "unreachable" exists so that being offline is never mistaken for being logged out: the saved
 * session is kept and the user can retry instead of being sent to the login screen.
 */
export type SessionState =
  | { status: 'restoring' }
  | { status: 'signedIn'; user: User }
  | { status: 'signedOut' }
  | { status: 'unreachable' };

export type SessionEvent =
  | { type: 'RESTORED'; user: User }
  | { type: 'NO_SESSION' }
  | { type: 'UNREACHABLE' }
  | { type: 'RETRY' }
  | { type: 'SIGNED_IN'; user: User }
  | { type: 'SIGNED_OUT' }
  | { type: 'EXPIRED' };

export const initialSession: SessionState = { status: 'restoring' };

const resuming = (state: SessionState) => state.status === 'restoring' || state.status === 'unreachable';

/** Pure transition function. Events that make no sense in a state leave it unchanged. */
export function sessionReducer(state: SessionState, event: SessionEvent): SessionState {
  switch (event.type) {
    case 'RESTORED':
      return resuming(state) ? { status: 'signedIn', user: event.user } : state;
    case 'NO_SESSION':
      return resuming(state) ? { status: 'signedOut' } : state;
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
      return state.status === 'signedIn' ? { status: 'signedOut' } : state;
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
