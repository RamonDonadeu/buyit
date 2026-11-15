import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { GoogleVerifier } from '../auth/google.js';
import { requireUser } from '../auth/guard.js';
import { AuthError, toPublicUser, type AuthService } from '../auth/service.js';

const registerBody = z.object({
  email: z.string().email().max(254),
  password: z.string().min(8).max(200),
  name: z.string().trim().min(1).max(80),
});
const loginBody = z.object({ email: z.string().email(), password: z.string().min(1).max(200) });
const googleBody = z.object({ idToken: z.string().min(10) });
const refreshBody = z.object({ refreshToken: z.string().min(10) });

interface Deps {
  auth: AuthService;
  verifyGoogle: GoogleVerifier;
  jwtSecret: string;
  rateLimit: number;
}

export async function authRoutes(app: FastifyInstance, { auth, verifyGoogle, jwtSecret, rateLimit }: Deps) {
  // Brute-force protection on the credential endpoints.
  const limited = { config: { rateLimit: { max: rateLimit, timeWindow: '1 minute' } } };

  app.post('/auth/register', limited, async (req, reply) => {
    const session = await auth.register(registerBody.parse(req.body));
    return reply.code(201).send(session);
  });

  app.post('/auth/login', limited, async (req) => auth.login(loginBody.parse(req.body)));

  app.post('/auth/google', limited, async (req) => {
    const { idToken } = googleBody.parse(req.body);
    const profile = await verifyGoogle(idToken);
    if (!profile) throw new AuthError('invalid_token', 401);
    return auth.loginWithGoogle(profile);
  });

  app.post('/auth/refresh', limited, async (req) => auth.refresh(refreshBody.parse(req.body).refreshToken));

  app.post('/auth/logout', async (req, reply) => {
    await auth.logout(refreshBody.parse(req.body).refreshToken);
    return reply.code(204).send();
  });

  app.get('/me', { preHandler: requireUser(jwtSecret) }, async (req, reply) => {
    const user = await auth.getUser(req.userId);
    if (!user) return reply.code(401).send({ error: 'unauthorized' });
    return toPublicUser(user);
  });
}
