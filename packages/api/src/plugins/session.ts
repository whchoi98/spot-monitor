import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Auth, SessionUser } from '../auth.js';
import { LOGIN_TTL_SEC, SESSION_TTL_SEC } from '../auth.js';

export const SESSION_COOKIE = 'sm_session';
export const LOGIN_COOKIE = 'sm_login';
export const DEV_USER: Readonly<SessionUser> = Object.freeze({ sub: 'dev', email: 'dev@local' });

const ATTRIBUTES = { httpOnly: true, secure: true, sameSite: 'lax', path: '/' } as const;

declare module 'fastify' {
  interface FastifyRequest {
    /** set on every route under /api; null elsewhere */
    user: SessionUser | null;
  }
}

export function setSessionCookie(reply: FastifyReply, value: string): void {
  reply.setCookie(SESSION_COOKIE, value, { ...ATTRIBUTES, maxAge: SESSION_TTL_SEC });
}
export function clearSessionCookie(reply: FastifyReply): void {
  reply.setCookie(SESSION_COOKIE, '', { ...ATTRIBUTES, maxAge: 0 });
}
export function setLoginCookie(reply: FastifyReply, value: string): void {
  reply.setCookie(LOGIN_COOKIE, value, { ...ATTRIBUTES, maxAge: LOGIN_TTL_SEC });
}
export function clearLoginCookie(reply: FastifyReply): void {
  reply.setCookie(LOGIN_COOKIE, '', { ...ATTRIBUTES, maxAge: 0 });
}

export function registerSession(app: FastifyInstance): void {
  app.decorateRequest('user', null);
}

/** onRequest hook of the /api scope: the request gets its user, or the answer is 401 JSON. */
export function requireUser(o: { auth: Auth; devAuth: boolean }) {
  return async (request: FastifyRequest, reply: FastifyReply): Promise<FastifyReply | undefined> => {
    const user = o.devAuth ? { ...DEV_USER } : o.auth.userFromCookie(request.cookies[SESSION_COOKIE]);
    // returning the reply ends the request here; the route handler does not run
    if (!user) return reply.code(401).send({ error: 'unauthorized' });
    request.user = user;
    return undefined;
  };
}

/** The user of a request on a route under /api. */
export function currentUser(request: FastifyRequest): SessionUser {
  if (!request.user) throw new Error('route is not under the /api scope');
  return request.user;
}
