import { describe, expect, it } from 'vitest';
import { ATTEMPTS, MAX_PHOTO_BYTES, PhotoError, encodeWithin, fit } from './photo';

describe('photo sizing', () => {
  it('fits the longest side and keeps the proportions', () => {
    expect(fit(4032, 3024, 1280)).toEqual({ width: 1280, height: 960 });
    expect(fit(3024, 4032, 1280)).toEqual({ width: 960, height: 1280 });
  });

  it('never enlarges', () => {
    expect(fit(640, 480, 1280)).toEqual({ width: 640, height: 480 });
  });

  it('keeps trying smaller encodings until one fits', async () => {
    const tried: number[] = [];
    const result = await encodeWithin(async (a) => {
      tried.push(a.side);
      return { body: { size: a.side > 960 ? MAX_PHOTO_BYTES + 1 : 1000 } };
    });
    expect(tried).toEqual([1280, 1280, 960]);
    expect(result.body.size).toBe(1000);
  });

  it('gives up when nothing fits or nothing comes out', async () => {
    let calls = 0;
    await expect(encodeWithin(async () => ({ body: { size: ++calls && 0 } }))).rejects.toBeInstanceOf(PhotoError);
    expect(calls).toBe(ATTEMPTS.length);
  });
});
