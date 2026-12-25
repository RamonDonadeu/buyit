import { initialPoll, pollReducer, type PollEvent } from './machines/polling';

/**
 * A request on a dropped connection may never end, so each one has a limit. It is short once the
 * link has proved to work, and long for the first answer and after a failure: a slow link must be
 * able to finish a full download.
 */
const LIMIT_MS = 10_000;
const PATIENT_LIMIT_MS = 30_000;

export interface Poller {
  /** Asks now and then every `everyMs`, unless it starts hidden. Returns the function that stops it. */
  start: (hidden: boolean) => () => void;
  /** Asks now, replacing the request in flight. */
  refresh: () => void;
  setHidden: (hidden: boolean) => void;
}

/** Drives machines/polling.ts. `load` must not apply its result once its signal is aborted. */
export function createPoller(load: (signal: AbortSignal) => Promise<void>, everyMs: number, onFail = () => {}): Poller {
  let state = initialPoll;
  let current: AbortController | null = null;
  let ticker: ReturnType<typeof setInterval> | undefined;
  let answered = false;

  const send = (event: PollEvent) => {
    const before = state.run;
    state = pollReducer(state, event);
    if (state.run !== before) ask(state.run);
  };

  const ask = (run: number) => {
    current?.abort();
    const mine = (current = new AbortController());
    let limit: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<never>((_, reject) => {
      limit = setTimeout(() => {
        mine.abort();
        reject(new Error('poll timed out'));
      }, answered ? LIMIT_MS : PATIENT_LIMIT_MS);
    });
    const end = (ok: boolean) => {
      clearTimeout(limit);
      if (current !== mine) return;
      answered = ok;
      if (!ok) onFail();
      send({ type: 'DONE', run });
    };
    Promise.race([load(mine.signal), expired]).then(
      () => end(true),
      () => end(false),
    );
  };

  const setHidden = (hidden: boolean) => {
    clearInterval(ticker);
    if (!hidden) ticker = setInterval(() => send({ type: 'TICK' }), everyMs);
    send({ type: hidden ? 'HIDE' : 'SHOW' });
  };

  return {
    start: (hidden) => {
      send({ type: 'REFRESH' });
      setHidden(hidden);
      return () => {
        clearInterval(ticker);
        current?.abort();
        current = null;
      };
    },
    refresh: () => send({ type: 'REFRESH' }),
    setHidden,
  };
}
