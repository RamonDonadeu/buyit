import { describe, expect, it } from 'vitest';
import { canInstall, initialInstall, installReducer, updateReducer, type InstallEvent, type InstallState } from './pwa';

const run = (s: InstallState, ...events: InstallEvent['type'][]) =>
  events.reduce((acc, type) => installReducer(acc, { type } as InstallEvent), s);

describe('install machine', () => {
  it('starts from the environment', () => {
    expect(initialInstall({ web: false, standalone: false, ios: false })).toEqual({ kind: 'unsupported' });
    expect(initialInstall({ web: true, standalone: true, ios: true })).toEqual({ kind: 'installed' });
    expect(initialInstall({ web: true, standalone: false, ios: true })).toEqual({ kind: 'iosManual' });
    expect(initialInstall({ web: true, standalone: false, ios: false })).toEqual({ kind: 'waiting' });
  });

  it('is installable only once the browser offers a prompt', () => {
    const waiting: InstallState = { kind: 'waiting' };
    expect(canInstall(waiting)).toBe(false);
    expect(run(waiting, 'PROMPT')).toEqual(waiting);
    const available = run(waiting, 'PROMPT_READY');
    expect(available).toEqual({ kind: 'available' });
    expect(canInstall(available)).toBe(true);
  });

  it('installs when the prompt is accepted', () => {
    expect(run({ kind: 'waiting' }, 'PROMPT_READY', 'PROMPT', 'ACCEPTED')).toEqual({ kind: 'installed' });
  });

  it('waits for a new prompt after a rejection (a prompt can only be shown once)', () => {
    const s = run({ kind: 'waiting' }, 'PROMPT_READY', 'PROMPT', 'REJECTED');
    expect(s).toEqual({ kind: 'waiting' });
    expect(canInstall(s)).toBe(false);
    expect(run(s, 'PROMPT_READY')).toEqual({ kind: 'available' });
  });

  it('ignores a second PROMPT while the dialog is open', () => {
    expect(run({ kind: 'available' }, 'PROMPT', 'PROMPT')).toEqual({ kind: 'prompting' });
  });

  it('becomes installed from any web state when the browser reports it', () => {
    for (const kind of ['waiting', 'available', 'iosManual', 'prompting'] as const) {
      expect(run({ kind }, 'INSTALLED')).toEqual({ kind: 'installed' });
    }
  });

  it('never leaves unsupported or installed', () => {
    for (const type of ['PROMPT_READY', 'PROMPT', 'ACCEPTED', 'REJECTED', 'INSTALLED'] as const) {
      expect(run({ kind: 'unsupported' }, type)).toEqual({ kind: 'unsupported' });
      expect(run({ kind: 'installed' }, type)).toEqual({ kind: 'installed' });
    }
  });

  it('keeps iOS on manual instructions', () => {
    expect(run({ kind: 'iosManual' }, 'PROMPT_READY', 'PROMPT')).toEqual({ kind: 'iosManual' });
    expect(canInstall({ kind: 'iosManual' })).toBe(true);
  });
});

describe('update machine', () => {
  it('offers a waiting version and applies it once', () => {
    const available = updateReducer({ kind: 'current' }, { type: 'UPDATE_READY' });
    expect(available).toEqual({ kind: 'available' });
    const applying = updateReducer(available, { type: 'APPLY' });
    expect(applying).toEqual({ kind: 'applying' });
    expect(updateReducer(applying, { type: 'UPDATE_READY' })).toEqual({ kind: 'applying' });
    expect(updateReducer(applying, { type: 'APPLY' })).toEqual({ kind: 'applying' });
  });

  it('cannot apply when there is nothing to apply', () => {
    expect(updateReducer({ kind: 'current' }, { type: 'APPLY' })).toEqual({ kind: 'current' });
  });
});
