import { describe, expect, it } from 'vitest';
import { hashPassword, verifyPassword } from './passwords.js';
import { hashToken, newRefreshToken, signAccessToken, verifyAccessToken } from './tokens.js';

const SECRET = 'x'.repeat(40);

describe('access tokens', () => {
  it('round-trips the user id', async () => {
    const t = await signAccessToken('user-1', SECRET);
    expect(await verifyAccessToken(t, SECRET)).toBe('user-1');
  });
  it('rejects a token signed with another secret', async () => {
    const t = await signAccessToken('user-1', SECRET);
    expect(await verifyAccessToken(t, 'y'.repeat(40))).toBeNull();
  });
});

describe('refresh tokens', () => {
  it('stores only a hash that matches the raw token', () => {
    const { token, hash } = newRefreshToken();
    expect(hash).toBe(hashToken(token));
    expect(hash).not.toContain(token);
  });
});

describe('passwords', () => {
  it('verifies correct and rejects wrong passwords', async () => {
    const h = await hashPassword('correct horse');
    expect(await verifyPassword(h, 'correct horse')).toBe(true);
    expect(await verifyPassword(h, 'wrong')).toBe(false);
  });
});
