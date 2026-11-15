import { and, eq, isNull } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { ApiError } from '../errors.js';
import { refreshTokens, users } from '../db/schema.js';
import type { GoogleProfile } from './google.js';
import { hashPassword, verifyPassword } from './passwords.js';
import { REFRESH_TTL_MS, hashToken, newRefreshToken, signAccessToken } from './tokens.js';

export type User = typeof users.$inferSelect;

export interface PublicUser {
  id: string;
  email: string;
  name: string;
  avatarUrl: string | null;
  plan: string;
}

export interface Session {
  user: PublicUser;
  accessToken: string;
  refreshToken: string;
}

export class AuthError extends ApiError {
  constructor(code: 'email_taken' | 'invalid_credentials' | 'invalid_token' | 'use_google', status: number) {
    super(code, status);
  }
}

export const toPublicUser = (u: User): PublicUser => ({
  id: u.id,
  email: u.email,
  name: u.name,
  avatarUrl: u.avatarUrl,
  plan: u.plan,
});

export function createAuthService(db: Db, jwtSecret: string) {
  async function issueSession(user: User): Promise<Session> {
    const { token, hash } = newRefreshToken();
    await db.insert(refreshTokens).values({
      userId: user.id,
      tokenHash: hash,
      expiresAt: new Date(Date.now() + REFRESH_TTL_MS),
    });
    return {
      user: toPublicUser(user),
      accessToken: await signAccessToken(user.id, jwtSecret),
      refreshToken: token,
    };
  }

  return {
    async register(input: { email: string; password: string; name: string }): Promise<Session> {
      const email = input.email.toLowerCase();
      const [existing] = await db.select({ id: users.id }).from(users).where(eq(users.email, email));
      if (existing) throw new AuthError('email_taken', 409);
      const [user] = await db
        .insert(users)
        .values({ email, name: input.name, passwordHash: await hashPassword(input.password) })
        .returning();
      return issueSession(user!);
    },

    async login(input: { email: string; password: string }): Promise<Session> {
      const [user] = await db.select().from(users).where(eq(users.email, input.email.toLowerCase()));
      if (!user) {
        // Hash anyway so response time doesn't reveal whether the email exists.
        await hashPassword(input.password);
        throw new AuthError('invalid_credentials', 401);
      }
      if (!user.passwordHash) throw new AuthError('use_google', 400);
      if (!(await verifyPassword(user.passwordHash, input.password))) {
        throw new AuthError('invalid_credentials', 401);
      }
      return issueSession(user);
    },

    async loginWithGoogle(profile: GoogleProfile): Promise<Session> {
      const email = profile.email.toLowerCase();
      let [user] = await db.select().from(users).where(eq(users.googleSub, profile.sub));
      if (!user) {
        // Google verified this email, so it is safe to link to an existing local account.
        [user] = await db.select().from(users).where(eq(users.email, email));
        if (user) {
          [user] = await db
            .update(users)
            .set({ googleSub: profile.sub, avatarUrl: user.avatarUrl ?? profile.picture ?? null })
            .where(eq(users.id, user.id))
            .returning();
        } else {
          [user] = await db
            .insert(users)
            .values({ email, name: profile.name, googleSub: profile.sub, avatarUrl: profile.picture ?? null })
            .returning();
        }
      }
      return issueSession(user!);
    },

    /** Rotates the refresh token: the old one is revoked and a new pair is returned. */
    async refresh(rawToken: string): Promise<Session> {
      const hash = hashToken(rawToken);
      const [row] = await db
        .update(refreshTokens)
        .set({ revokedAt: new Date() })
        .where(and(eq(refreshTokens.tokenHash, hash), isNull(refreshTokens.revokedAt)))
        .returning();
      if (!row || row.expiresAt < new Date()) throw new AuthError('invalid_token', 401);
      const [user] = await db.select().from(users).where(eq(users.id, row.userId));
      if (!user) throw new AuthError('invalid_token', 401);
      return issueSession(user);
    },

    async logout(rawToken: string): Promise<void> {
      await db
        .update(refreshTokens)
        .set({ revokedAt: new Date() })
        .where(and(eq(refreshTokens.tokenHash, hashToken(rawToken)), isNull(refreshTokens.revokedAt)));
    },

    async getUser(id: string): Promise<User | undefined> {
      const [user] = await db.select().from(users).where(eq(users.id, id));
      return user;
    },
  };
}

export type AuthService = ReturnType<typeof createAuthService>;
