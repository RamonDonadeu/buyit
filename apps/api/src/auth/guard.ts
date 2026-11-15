import type { FastifyReply, FastifyRequest } from 'fastify';
import { verifyAccessToken } from './tokens.js';

declare module 'fastify' {
  interface FastifyRequest {
    userId: string;
  }
}

/** preHandler: rejects with 401 unless a valid Bearer access token is present. */
export function requireUser(jwtSecret: string) {
  return async (req: FastifyRequest, reply: FastifyReply) => {
    const header = req.headers.authorization ?? '';
    const userId = header.startsWith('Bearer ') ? await verifyAccessToken(header.slice(7), jwtSecret) : null;
    if (!userId) return reply.code(401).send({ error: 'unauthorized' });
    req.userId = userId;
  };
}
