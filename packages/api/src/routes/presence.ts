import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Presence } from '../data/presence.js';
import { VISITOR_COOKIE, VISITOR_PATH, VISITOR_TTL_SEC } from '../data/presence.js';
import { clientAddress } from '../plugins/rateLimit.js';

const COOKIE = { httpOnly: true, secure: true, sameSite: 'lax', path: VISITOR_PATH, maxAge: VISITOR_TTL_SEC } as const;
/** A page of another site cannot add this header to a request without the browser asking this server first. */
const OWN_HEADER = 'x-spot-monitor';

/** The count could not be read or written: the answer says so, and never carries numbers that were not read. */
function unavailable(request: FastifyRequest, reply: FastifyReply, err: unknown): FastifyReply {
  request.log.error({ err }, 'visitor count failed');
  return reply.code(503).header('retry-after', '5').send({ error: 'presence-unavailable' });
}

/**
 * Registered inside the /api scope. GET hands a browser its visitor cookie and answers with the
 * two numbers; POST is the signal of a browser that kept the cookie, sent every 30 seconds while
 * the page is in view. A client that keeps no cookie is never counted.
 */
export function registerPresence(api: FastifyInstance, o: { presence: Presence }): void {
  const { presence } = o;

  api.get('/presence', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    if (presence.visitorOf(request.cookies[VISITOR_COOKIE]) === null) reply.setCookie(VISITOR_COOKIE, presence.issue(), COOKIE);
    try {
      return await presence.snapshot();
    } catch (err) {
      return unavailable(request, reply, err);
    }
  });

  api.post('/presence', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    const site = request.headers['sec-fetch-site'];
    if (request.headers[OWN_HEADER] !== '1' || (site !== undefined && site !== 'same-origin')) return reply.code(403).send({ error: 'cross-site' });
    const visitor = presence.visitorOf(request.cookies[VISITOR_COOKIE]);
    if (visitor === null) return reply.code(400).send({ error: 'no-visitor' });
    try {
      await presence.beat(visitor, clientAddress(request));
      return await presence.snapshot();
    } catch (err) {
      return unavailable(request, reply, err);
    }
  });
}
