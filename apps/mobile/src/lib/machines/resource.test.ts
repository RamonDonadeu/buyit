import { describe, expect, it } from 'vitest';
import { initialResource, resourceData, resourceReducer, type Resource, type ResourceEvent } from './resource';

const run = (events: ResourceEvent<number[]>[], from: Resource<number[]> = initialResource()) =>
  events.reduce(resourceReducer, from);

describe('resource machine', () => {
  it('loads data', () => {
    const r = run([{ type: 'RELOAD', requestId: 1 }, { type: 'LOADED', requestId: 1, data: [1] }]);
    expect(r).toEqual({ status: 'ready', data: [1], requestId: 1 });
    expect(resourceData(r)).toEqual([1]);
  });

  it('fails visibly when there is nothing to show', () => {
    const r = run([{ type: 'RELOAD', requestId: 1 }, { type: 'FAILED', requestId: 1 }]);
    expect(r.status).toBe('failed');
    expect(resourceData(r)).toBeUndefined();
  });

  it('keeps the previous data when a refresh fails', () => {
    const r = run([
      { type: 'RELOAD', requestId: 1 },
      { type: 'LOADED', requestId: 1, data: [1] },
      { type: 'RELOAD', requestId: 2 },
      { type: 'FAILED', requestId: 2 },
    ]);
    expect(r).toEqual({ status: 'ready', data: [1], requestId: 2 });
  });

  it('ignores a slower, older response', () => {
    const r = run([
      { type: 'RELOAD', requestId: 1 },
      { type: 'RELOAD', requestId: 2 }, // filter changed
      { type: 'LOADED', requestId: 2, data: [2] },
      { type: 'LOADED', requestId: 1, data: [1] },
    ]);
    expect(resourceData(r)).toEqual([2]);
  });
});
