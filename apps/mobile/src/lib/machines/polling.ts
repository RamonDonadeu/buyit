/**
 * Keeps one thing fresh by asking for it every few seconds, with at most one request in flight.
 *
 *   waiting ──TICK──▶ loading ──DONE──▶ waiting
 *                        └──TICK──▶ overdue ──DONE──▶ loading   (the skipped poll goes out at once)
 *   any ──HIDE──▶ hidden ──SHOW──▶ loading                      (nobody is looking: no polls)
 *   any ──REFRESH──▶ loading                                    (hidden stays hidden, but asks once)
 *
 * Every new request gets the next `run`; the one before it is cancelled and its DONE is ignored.
 */
export type PollPhase = 'waiting' | 'loading' | 'overdue' | 'hidden';
export type PollState = { phase: PollPhase; run: number };
export type PollEvent = { type: 'TICK' | 'REFRESH' | 'HIDE' | 'SHOW' } | { type: 'DONE'; run: number };

export const initialPoll: PollState = { phase: 'waiting', run: 0 };

export function pollReducer(state: PollState, event: PollEvent): PollState {
  const ask: PollState = { phase: 'loading', run: state.run + 1 };
  switch (event.type) {
    case 'TICK':
      if (state.phase === 'waiting') return ask;
      return state.phase === 'loading' ? { ...state, phase: 'overdue' } : state;
    case 'REFRESH':
      return state.phase === 'hidden' ? { ...ask, phase: 'hidden' } : ask;
    case 'HIDE':
      return { ...state, phase: 'hidden' };
    case 'SHOW':
      return state.phase === 'hidden' ? ask : state;
    case 'DONE':
      if (event.run !== state.run) return state;
      if (state.phase === 'overdue') return ask;
      return state.phase === 'loading' ? { ...state, phase: 'waiting' } : state;
  }
}
