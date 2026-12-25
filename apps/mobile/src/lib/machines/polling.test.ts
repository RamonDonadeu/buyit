import { describe, expect, it } from 'vitest';
import { initialPoll, pollReducer, type PollEvent, type PollState } from './polling';

const run = (events: PollEvent[], from: PollState = initialPoll) => events.reduce(pollReducer, from);

describe('polling machine', () => {
  it('asks on each tick once the previous answer is in', () => {
    const asked = run([{ type: 'TICK' }]);
    expect(asked).toEqual({ phase: 'loading', run: 1 });
    expect(run([{ type: 'DONE', run: 1 }, { type: 'TICK' }], asked)).toEqual({ phase: 'loading', run: 2 });
  });

  it('never starts a second request on a tick, but catches up as soon as the first ends', () => {
    const slow = run([{ type: 'TICK' }, { type: 'TICK' }, { type: 'TICK' }]);
    expect(slow).toEqual({ phase: 'overdue', run: 1 });
    expect(run([{ type: 'DONE', run: 1 }], slow)).toEqual({ phase: 'loading', run: 2 });
  });

  it('replaces the request in flight on a refresh and ignores the old one ending', () => {
    const s = run([{ type: 'TICK' }, { type: 'REFRESH' }, { type: 'DONE', run: 1 }]);
    expect(s).toEqual({ phase: 'loading', run: 2 });
  });

  it('stops while hidden and asks at once on return, even with a request still hanging', () => {
    const hidden = run([{ type: 'TICK' }, { type: 'HIDE' }, { type: 'TICK' }]);
    expect(hidden).toEqual({ phase: 'hidden', run: 1 });
    expect(run([{ type: 'SHOW' }], hidden)).toEqual({ phase: 'loading', run: 2 });
    expect(run([{ type: 'DONE', run: 1 }, { type: 'TICK' }], hidden)).toEqual(hidden);
  });

  it('refreshes once while hidden without waking the polls', () => {
    const s = run([{ type: 'HIDE' }, { type: 'REFRESH' }]);
    expect(s).toEqual({ phase: 'hidden', run: 1 });
    expect(run([{ type: 'DONE', run: 1 }, { type: 'TICK' }], s)).toEqual(s);
  });

  it('ignores SHOW when it was not hidden', () => {
    expect(run([{ type: 'TICK' }, { type: 'SHOW' }])).toEqual({ phase: 'loading', run: 1 });
  });
});
