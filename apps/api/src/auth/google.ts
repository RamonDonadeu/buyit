import { OAuth2Client } from 'google-auth-library';

export interface GoogleProfile {
  sub: string;
  email: string;
  name: string;
  picture?: string;
}

export type GoogleVerifier = (idToken: string) => Promise<GoogleProfile | null>;

export function createGoogleVerifier(clientIds: string[]): GoogleVerifier {
  const client = new OAuth2Client();
  return async (idToken) => {
    if (clientIds.length === 0) return null;
    try {
      const ticket = await client.verifyIdToken({ idToken, audience: clientIds });
      const p = ticket.getPayload();
      if (!p?.sub || !p.email || !p.email_verified) return null;
      return { sub: p.sub, email: p.email, name: p.name ?? p.email.split('@')[0]!, picture: p.picture };
    } catch {
      return null;
    }
  };
}
