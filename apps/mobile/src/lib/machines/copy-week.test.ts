import { describe, expect, it } from 'vitest';
import { copyMessage, copyReducer, type Copy, type CopyEvent } from './copy-week';

const run = (...events: CopyEvent[]) => events.reduce<Copy>(copyReducer, { status: 'idle' });

describe('copying a week', () => {
  it('copies straight away onto an empty week', () => {
    expect(run({ type: 'START', planned: false })).toEqual({ status: 'copying', replace: false, inSheet: false });
  });

  it('asks first when something is planned, filling or replacing after a confirmation', () => {
    expect(run({ type: 'START', planned: true }, { type: 'FILL' })).toEqual({ status: 'copying', replace: false, inSheet: true });
    const confirming = run({ type: 'START', planned: true }, { type: 'REPLACE' });
    expect(confirming).toEqual({ status: 'confirming' });
    expect(copyReducer(confirming, { type: 'CONFIRM' })).toEqual({ status: 'copying', replace: true, inSheet: false });
    expect(copyReducer(confirming, { type: 'CANCEL' })).toEqual({ status: 'idle' });
  });

  it('ignores a second tap while copying', () => {
    const copying = run({ type: 'START', planned: false });
    expect(copyReducer(copying, { type: 'START', planned: false })).toBe(copying);
    expect(copyReducer(copying, { type: 'CANCEL' })).toBe(copying);
  });

  it('retries the same kind of copy after a failure', () => {
    const failed = run({ type: 'START', planned: true }, { type: 'REPLACE' }, { type: 'CONFIRM' }, { type: 'FAIL' });
    expect(copyReducer(failed, { type: 'RETRY' })).toEqual({ status: 'copying', replace: true, inSheet: true });
  });

  it('says what happened', () => {
    expect(copyMessage({ copied: 0, previousEmpty: true })).toContain('vacía');
    expect(copyMessage({ copied: 0, previousEmpty: false })).toContain('hueco');
    expect(copyMessage({ copied: 1, previousEmpty: false })).toBe('1 plato copiado');
    expect(copyMessage({ copied: 4, previousEmpty: false })).toBe('4 platos copiados');
  });
});
