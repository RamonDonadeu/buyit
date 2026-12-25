import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPoller } from './poller';

interface Call {
  signal: AbortSignal;
  ok: () => void;
  fail: () => void;
}

function setup() {
  const calls: Call[] = [];
  const onFail = vi.fn();
  // Ignores its signal, like a request stuck where cancelling does not reach.
  const load = (signal: AbortSignal) =>
    new Promise<void>((ok, fail) => calls.push({ signal, ok, fail: () => fail(new Error('network_error')) }));
  return { calls, onFail, poller: createPoller(load, 4000, onFail) };
}

const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe('poller', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('asks at once and then on a steady beat', async () => {
    const { calls, poller } = setup();
    poller.start(false);
    expect(calls).toHaveLength(1);
    calls[0].ok();
    await wait(4000);
    expect(calls).toHaveLength(2);
    calls[1].ok();
    await wait(4000);
    expect(calls).toHaveLength(3);
  });

  it('keeps one request in flight and catches up when it ends', async () => {
    const { calls, poller } = setup();
    poller.start(false);
    await wait(9000);
    expect(calls).toHaveLength(1);
    calls[0].ok();
    await wait(0);
    expect(calls).toHaveLength(2);
  });

  it('gives up on a hung request and keeps polling', async () => {
    const { calls, onFail, poller } = setup();
    poller.start(false);
    calls[0].ok();
    await wait(4000);
    await wait(10_000);
    expect(calls[1].signal.aborted).toBe(true);
    expect(onFail).toHaveBeenCalledTimes(1);
    expect(calls).toHaveLength(3);
    // After a failure a slow link gets longer.
    await wait(29_000);
    expect(calls[2].signal.aborted).toBe(false);
    calls[2].ok();
    await wait(4000);
    expect(calls).toHaveLength(4);
  });

  it('keeps the long limit until something was really asked for', async () => {
    const signals: AbortSignal[] = [];
    const poller = createPoller((signal) => {
      signals.push(signal);
      return signals.length === 1 ? Promise.resolve(false) : new Promise(() => {});
    }, 4000);
    poller.start(false);
    await wait(4000);
    await wait(29_000);
    expect(signals[1].aborted).toBe(false);
    await wait(1000);
    expect(signals[1].aborted).toBe(true);
  });

  it('goes on after failures and reports each', async () => {
    const { calls, onFail, poller } = setup();
    poller.start(false);
    calls[0].fail();
    await wait(4000);
    calls[1].fail();
    await wait(4000);
    expect(calls).toHaveLength(3);
    expect(onFail).toHaveBeenCalledTimes(2);
  });

  it('does not report a request it replaced', async () => {
    const { calls, onFail, poller } = setup();
    poller.start(false);
    poller.refresh();
    expect(calls[0].signal.aborted).toBe(true);
    calls[0].fail();
    await wait(0);
    expect(onFail).not.toHaveBeenCalled();
    expect(calls).toHaveLength(2);
  });

  it('is silent while hidden and asks at once on return', async () => {
    const { calls, poller } = setup();
    poller.start(false);
    calls[0].ok();
    await wait(0);
    poller.setHidden(true);
    await wait(60_000);
    expect(calls).toHaveLength(1);
    poller.setHidden(false);
    expect(calls).toHaveLength(2);
    calls[1].ok();
    await wait(4000);
    expect(calls).toHaveLength(3);
  });

  it('loads once when it starts hidden', async () => {
    const { calls, poller } = setup();
    poller.start(true);
    calls[0].ok();
    await wait(60_000);
    expect(calls).toHaveLength(1);
  });

  it('stops for good', async () => {
    const { calls, onFail, poller } = setup();
    const stop = poller.start(false);
    stop();
    expect(calls[0].signal.aborted).toBe(true);
    calls[0].fail();
    await wait(60_000);
    expect(calls).toHaveLength(1);
    expect(onFail).not.toHaveBeenCalled();
  });
});
