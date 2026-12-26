import { describe, expect, it } from 'vitest';
import { initialSession, refreshRejected, restoreEvent, sessionReducer, type SessionEvent, type SessionState } from './session';

const user = { id: 'u1', email: 'a@b.c', name: 'Ana', avatarUrl: null, plan: 'free' };
const run = (events: SessionEvent[], from: SessionState = initialSession) => events.reduce(sessionReducer, from);

describe('session machine', () => {
  it('restores a saved session', () => {
    expect(run([restoreEvent({ kind: 'restored', user })])).toEqual({ status: 'signedIn', user });
  });

  it('goes to login when there is no saved session', () => {
    expect(run([restoreEvent({ kind: 'none' })])).toEqual({ status: 'signedOut' });
  });

  it('never treats "offline" as "logged out": it waits for a retry', () => {
    const offline = run([restoreEvent({ kind: 'unreachable' })]);
    expect(offline).toEqual({ status: 'unreachable' });
    expect(run([{ type: 'RETRY' }, { type: 'RESTORED', user }], offline)).toEqual({ status: 'signedIn', user });
  });

  it('goes on by itself when a slow answer arrives on the offline screen', () => {
    const offline: SessionState = { status: 'unreachable' };
    expect(run([restoreEvent({ kind: 'restored', user })], offline)).toEqual({ status: 'signedIn', user });
    expect(run([restoreEvent({ kind: 'none' })], offline)).toEqual({ status: 'signedOut' });
    expect(run([restoreEvent({ kind: 'unreachable' })], offline)).toEqual(offline);
  });

  it('ignores a late answer after leaving the offline screen', () => {
    const left = run([{ type: 'UNREACHABLE' }, { type: 'SIGNED_OUT' }]);
    expect(run([restoreEvent({ kind: 'restored', user })], left)).toBe(left);
  });

  it('lets the user leave the offline screen to use another account', () => {
    expect(run([{ type: 'UNREACHABLE' }, { type: 'SIGNED_OUT' }])).toEqual({ status: 'signedOut' });
  });

  it('signs in, signs out and expires', () => {
    const signedIn = run([{ type: 'NO_SESSION' }, { type: 'SIGNED_IN', user }]);
    expect(signedIn).toEqual({ status: 'signedIn', user });
    expect(sessionReducer(signedIn, { type: 'EXPIRED' })).toEqual({ status: 'signedOut' });
    expect(sessionReducer(signedIn, { type: 'SIGNED_OUT' })).toEqual({ status: 'signedOut' });
  });

  it('takes a late answer on the offline screen', () => {
    expect(run([{ type: 'UNREACHABLE' }, { type: 'RESTORED', user }])).toEqual({ status: 'signedIn', user });
    expect(run([{ type: 'UNREACHABLE' }, { type: 'EXPIRED' }])).toEqual({ status: 'signedOut' });
  });

  it('opens with the kept user and waits for the server to confirm the session', () => {
    const resumed = run([{ type: 'KEPT', user }]);
    expect(resumed).toEqual({ status: 'resumed', user });
    const renamed = { ...user, name: 'Ana B.' };
    expect(sessionReducer(resumed, { type: 'RESTORED', user: renamed })).toEqual({ status: 'signedIn', user: renamed });
  });

  it('still ends at login when the kept session turns out to be over', () => {
    for (const type of ['NO_SESSION', 'EXPIRED', 'SIGNED_OUT'] as const) {
      expect(run([{ type: 'KEPT', user }, { type }])).toEqual({ status: 'signedOut' });
    }
  });

  it('stays open offline with the kept user', () => {
    const offline = run([{ type: 'KEPT', user }, { type: 'UNREACHABLE' }]);
    expect(offline).toEqual({ status: 'resumed', user });
    expect(sessionReducer(offline, { type: 'RESTORED', user })).toEqual({ status: 'signedIn', user });
  });

  it('never puts the kept user over a later state', () => {
    const other = { ...user, id: 'u2' };
    for (const state of [{ status: 'signedOut' }, { status: 'signedIn', user: other }] as SessionState[]) {
      expect(sessionReducer(state, { type: 'KEPT', user })).toBe(state);
    }
  });

  it('switches to the other account when the saved session is now theirs', () => {
    const other = { ...user, id: 'u2' };
    expect(run([{ type: 'RESTORED', user }, { type: 'RESTORED', user: other }])).toEqual({ status: 'signedIn', user: other });
  });

  it('ignores events that do not apply to the current state', () => {
    const signedIn: SessionState = { status: 'signedIn', user };
    expect(sessionReducer(signedIn, { type: 'RESTORED', user })).toBe(signedIn);
    expect(sessionReducer(signedIn, { type: 'UNREACHABLE' })).toBe(signedIn);
    expect(sessionReducer(signedIn, { type: 'RETRY' })).toBe(signedIn);
    const signedOut: SessionState = { status: 'signedOut' };
    expect(sessionReducer(signedOut, { type: 'EXPIRED' })).toBe(signedOut);
    // A login can't race the initial restore.
    expect(sessionReducer(initialSession, { type: 'SIGNED_IN', user })).toBe(initialSession);
  });
});

describe('rejected refresh', () => {
  it('signs out when the rejected token is still the saved one', () => {
    expect(refreshRejected('t1', 't1')).toBe('signOut');
    expect(refreshRejected('t1', null)).toBe('signOut');
  });

  it('retries with the newer token another tab saved meanwhile', () => {
    expect(refreshRejected('t1', 't2')).toBe('retry');
  });
});
