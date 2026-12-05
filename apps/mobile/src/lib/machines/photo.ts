/** How a picked photo is shrunk before uploading, shared by the web and native pickers. */

/** Under the API's limit of 1,000,000 bytes. */
export const MAX_PHOTO_BYTES = 900_000;

export interface Attempt {
  /** Longest side, in pixels. */
  side: number;
  /** JPEG quality, 0 to 1. */
  quality: number;
}

export const ATTEMPTS: readonly Attempt[] = [
  { side: 1280, quality: 0.82 },
  { side: 1280, quality: 0.65 },
  { side: 960, quality: 0.65 },
  { side: 720, quality: 0.6 },
];

/** The size that fits `side` on the longest edge, never enlarging. */
export function fit(width: number, height: number, side: number): { width: number; height: number } {
  const scale = Math.min(1, side / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

export class PhotoError extends Error {
  constructor(public reason: 'unreadable' | 'permission') {
    super(reason);
  }
}

/** The first encoding small enough to upload, from best to smallest. */
export async function encodeWithin<T extends { body: { size: number } }>(encode: (attempt: Attempt) => Promise<T>): Promise<T> {
  for (const attempt of ATTEMPTS) {
    const result = await encode(attempt);
    if (result.body.size > 0 && result.body.size <= MAX_PHOTO_BYTES) return result;
  }
  throw new PhotoError('unreadable');
}
