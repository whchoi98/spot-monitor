// Cognito hosted UI login (authorization code with PKCE) and the signed cookies.
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import type { JWTVerifyGetKey } from 'jose';
import type { Config } from './config.js';

export type AuthErrorCode = 'login_expired' | 'state_mismatch' | 'login_denied' | 'missing_code' | 'token_exchange_failed' | 'invalid_id_token';

export class AuthError extends Error {
  readonly code: AuthErrorCode;
  constructor(code: AuthErrorCode, message: string = code) {
    super(message);
    this.name = 'AuthError';
    this.code = code;
  }
}

export interface SessionUser {
  sub: string;
  email: string;
}

export const SESSION_TTL_SEC = 12 * 3600;
export const LOGIN_TTL_SEC = 600;
const TOKEN_TIMEOUT_MS = 10_000;
const MAX_NAME_LENGTH = 254;

const hmac = (body: string, key: Buffer): Buffer => createHmac('sha256', key).update(body).digest();

/** `<base64url JSON>.<base64url HMAC-SHA256>`. The payload carries its own expiry (`exp`, ms). */
export function signCookie(payload: object, key: Buffer): string {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${body}.${hmac(body, key).toString('base64url')}`;
}

/** The payload, or null when the value is malformed, signed with another key, or expired. */
function readSigned(value: unknown, key: Buffer, nowMs: number): (Record<string, unknown> & { exp: number }) | null {
  if (typeof value !== 'string') return null;
  const parts = value.split('.');
  const [body, mac] = parts;
  if (parts.length !== 2 || !body || !mac) return null;
  const expected = hmac(body, key);
  const given = Buffer.from(mac, 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (!payload || typeof payload !== 'object') return null;
  const exp = (payload as { exp?: unknown }).exp;
  if (typeof exp !== 'number' || exp <= nowMs) return null;
  return payload as Record<string, unknown> & { exp: number };
}

/** The session of a session cookie, or null. A signed value of another kind is not a session. */
export function verifyCookie(value: string, key: Buffer, nowMs: number): { sub: string; email: string; exp: number } | null {
  const payload = readSigned(value, key, nowMs);
  if (!payload || typeof payload['sub'] !== 'string' || !payload['sub'] || typeof payload['email'] !== 'string') return null;
  return { sub: payload['sub'], email: payload['email'], exp: payload.exp };
}

/** Compares two texts without leaking where they differ. */
export function sameText(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/**
 * Checks an ID token of the user pool: signature (the pool's JWKS), issuer, audience, expiry and
 * token_use. A user without an email attribute is named by the user name.
 */
export function createIdTokenVerifier(o: { region: string; userPoolId: string; clientId: string; jwks?: unknown }): (token: string) => Promise<SessionUser> {
  const issuer = `https://cognito-idp.${o.region}.amazonaws.com/${o.userPoolId}`;
  const keys = (o.jwks as JWTVerifyGetKey | undefined) ?? createRemoteJWKSet(new URL(`${issuer}/.well-known/jwks.json`));
  return async (token) => {
    const { payload } = await jwtVerify(token, keys, { issuer, audience: o.clientId, algorithms: ['RS256'] });
    if (payload['token_use'] !== 'id') throw new Error('token_use is not id');
    if (typeof payload.sub !== 'string' || !payload.sub) throw new Error('the id token has no sub');
    const name = [payload['email'], payload['cognito:username']].find((v): v is string => typeof v === 'string' && v.length > 0) ?? payload.sub;
    return { sub: payload.sub, email: name.slice(0, MAX_NAME_LENGTH) };
  };
}

export interface Auth {
  loginUrl(state: string, challenge: string): string;
  exchange(code: string, verifier: string): Promise<SessionUser>;
  logoutUrl(): string;
  /** A new login attempt: random state and PKCE verifier, kept in a signed value for 10 minutes. */
  startLogin(): { state: string; verifier: string; challenge: string; cookie: string };
  loginFromCookie(value: string | undefined): { state: string; verifier: string } | null;
  sessionCookie(user: SessionUser): string;
  userFromCookie(value: string | undefined): SessionUser | null;
}

export function createAuth(o: {
  config: Config;
  cookieKey: Buffer;
  fetchImpl?: typeof fetch;
  verifyIdToken: (token: string) => Promise<SessionUser>;
  /** epoch milliseconds */
  now?: () => number;
}): Auth {
  const { config, cookieKey, verifyIdToken } = o;
  const fetchImpl = o.fetchImpl ?? fetch;
  const now = o.now ?? Date.now;
  const redirectUri = `${config.publicBaseUrl}/auth/callback`;
  const hosted = (): { base: string; clientId: string } => {
    if (!config.cognito) throw new Error('the hosted login is not configured');
    return { base: `https://${config.cognito.domain}`, clientId: config.cognito.clientId };
  };

  return {
    loginUrl(state, challenge) {
      const { base, clientId } = hosted();
      const url = new URL(`${base}/oauth2/authorize`);
      url.search = new URLSearchParams({
        response_type: 'code',
        client_id: clientId,
        redirect_uri: redirectUri,
        scope: 'openid email profile',
        state,
        code_challenge: challenge,
        code_challenge_method: 'S256',
      }).toString();
      return url.toString();
    },

    async exchange(code, verifier) {
      const { base, clientId } = hosted();
      let idToken: unknown;
      try {
        const response = await fetchImpl(`${base}/oauth2/token`, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ grant_type: 'authorization_code', client_id: clientId, code, redirect_uri: redirectUri, code_verifier: verifier }).toString(),
          signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS),
        });
        if (!response.ok) throw new Error(`token endpoint answered ${response.status}`);
        idToken = ((await response.json()) as { id_token?: unknown }).id_token;
        if (typeof idToken !== 'string' || !idToken) throw new Error('no id_token in the answer');
      } catch (err) {
        throw new AuthError('token_exchange_failed', (err as Error).message);
      }
      try {
        return await verifyIdToken(idToken);
      } catch (err) {
        throw new AuthError('invalid_id_token', (err as Error).message);
      }
    },

    logoutUrl() {
      const { base, clientId } = hosted();
      const url = new URL(`${base}/logout`);
      url.search = new URLSearchParams({ client_id: clientId, logout_uri: `${config.publicBaseUrl}/` }).toString();
      return url.toString();
    },

    startLogin() {
      const verifier = randomBytes(32).toString('base64url');
      const state = randomBytes(16).toString('base64url');
      const challenge = createHash('sha256').update(verifier).digest('base64url');
      const cookie = signCookie({ kind: 'login', state, verifier, exp: now() + LOGIN_TTL_SEC * 1000 }, cookieKey);
      return { state, verifier, challenge, cookie };
    },

    loginFromCookie(value) {
      const payload = readSigned(value, cookieKey, now());
      if (!payload || payload['kind'] !== 'login' || typeof payload['state'] !== 'string' || typeof payload['verifier'] !== 'string') return null;
      return { state: payload['state'], verifier: payload['verifier'] };
    },

    sessionCookie(user) {
      return signCookie({ sub: user.sub, email: user.email, exp: now() + SESSION_TTL_SEC * 1000 }, cookieKey);
    },

    userFromCookie(value) {
      if (typeof value !== 'string') return null;
      const session = verifyCookie(value, cookieKey, now());
      return session ? { sub: session.sub, email: session.email } : null;
    },
  };
}
