import { createHash } from 'node:crypto';
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from 'jose';
import { describe, expect, it } from 'vitest';
import { AuthError, createAuth, createIdTokenVerifier, signCookie, verifyCookie } from './auth.js';
import { CHAT_DEFAULTS, type Config } from './config.js';

const key = Buffer.alloc(32, 7);
const otherKey = Buffer.alloc(32, 8);
const NOW_MS = 1_797_700_000_000;
const session = { sub: 'user-1', email: 'user@example.com', exp: NOW_MS + 60_000 };
const config: Config = {
  port: 8080, region: 'ap-northeast-2', tableName: 't', bucketName: 'b', dataDir: null,
  cognito: { domain: 'x.auth.ap-northeast-2.amazoncognito.com', clientId: 'client-1', userPoolId: 'ap-northeast-2_AbCdEfGhI' },
  cookieKeySecretId: 'secret', publicBaseUrl: 'https://app.example.com', staticDir: '/nonexistent', devAuth: false, access: 'login', apiRequestsPerMinute: 240, logLevel: 'info',
  forecast: { perDay: 300, perVisitorHour: 10, perAddressDay: 20, cacheSec: 43_200, effort: 'low' }, chat: CHAT_DEFAULTS,
};

describe('signCookie and verifyCookie', () => {
  it('returns the payload of a cookie signed with the same key', () => {
    expect(verifyCookie(signCookie(session, key), key, NOW_MS)).toEqual(session);
  });
  it('rejects a cookie signed with another key', () => {
    expect(verifyCookie(signCookie(session, key), otherKey, NOW_MS)).toBeNull();
  });
  it('rejects a cookie whose payload was changed', () => {
    const [, mac] = signCookie(session, key).split('.');
    const forged = Buffer.from(JSON.stringify({ ...session, sub: 'admin' })).toString('base64url');
    expect(verifyCookie(`${forged}.${mac}`, key, NOW_MS)).toBeNull();
  });
  it('rejects a cookie at or after its expiry', () => {
    const value = signCookie(session, key);
    expect(verifyCookie(value, key, session.exp - 1)).toEqual(session);
    expect(verifyCookie(value, key, session.exp)).toBeNull();
  });
  it('rejects text that is not a signed cookie', () => {
    for (const value of ['', 'abc', 'a.b.c', '.x', 'x.']) expect(verifyCookie(value, key, NOW_MS)).toBeNull();
  });
  it('rejects a signed payload that is not a session', () => {
    expect(verifyCookie(signCookie({ kind: 'login', state: 's', verifier: 'v', exp: NOW_MS + 1000 }, key), key, NOW_MS)).toBeNull();
    expect(verifyCookie(signCookie({ sub: 'user-1', exp: NOW_MS + 1000 }, key), key, NOW_MS)).toBeNull();
  });
});

describe('createAuth', () => {
  const make = (fetchImpl: typeof fetch, verifyIdToken = async (_t: string) => ({ sub: 'user-1', email: 'user@example.com' })) =>
    createAuth({ config, cookieKey: key, fetchImpl, verifyIdToken, now: () => NOW_MS });
  const noFetch: typeof fetch = async () => {
    throw new Error('not expected');
  };

  it('builds the login address of the hosted UI', () => {
    const url = new URL(make(noFetch).loginUrl('state-1', 'challenge-1'));
    expect(url.origin + url.pathname).toBe('https://x.auth.ap-northeast-2.amazoncognito.com/oauth2/authorize');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      response_type: 'code', client_id: 'client-1', redirect_uri: 'https://app.example.com/auth/callback', scope: 'openid email profile',
      state: 'state-1', code_challenge: 'challenge-1', code_challenge_method: 'S256',
    });
  });
  it('exchanges the code and returns the user of the ID token', async () => {
    let asked: { url: string; body: URLSearchParams } | undefined;
    const auth = make(async (input, init) => {
      asked = { url: String(input), body: new URLSearchParams(String(init?.body)) };
      return new Response(JSON.stringify({ id_token: 'token-1' }), { status: 200 });
    });
    expect(await auth.exchange('code-1', 'verifier-1')).toEqual({ sub: 'user-1', email: 'user@example.com' });
    expect(asked!.url).toBe('https://x.auth.ap-northeast-2.amazoncognito.com/oauth2/token');
    expect(Object.fromEntries(asked!.body)).toEqual({
      grant_type: 'authorization_code', client_id: 'client-1', code: 'code-1', redirect_uri: 'https://app.example.com/auth/callback', code_verifier: 'verifier-1',
    });
  });
  it('fails with token_exchange_failed when the token endpoint refuses or sends no ID token', async () => {
    await expect(make(async () => new Response('{}', { status: 400 })).exchange('c', 'v')).rejects.toMatchObject({ name: 'AuthError', code: 'token_exchange_failed' });
    await expect(make(async () => new Response('{}', { status: 200 })).exchange('c', 'v')).rejects.toBeInstanceOf(AuthError);
  });
  it('fails with invalid_id_token when the ID token does not verify', async () => {
    const auth = make(
      async () => new Response(JSON.stringify({ id_token: 'bad' }), { status: 200 }),
      async () => {
        throw new Error('signature verification failed');
      },
    );
    await expect(auth.exchange('c', 'v')).rejects.toMatchObject({ code: 'invalid_id_token' });
  });
  it('builds the logout address', () => {
    const url = new URL(make(noFetch).logoutUrl());
    expect(url.origin + url.pathname).toBe('https://x.auth.ap-northeast-2.amazoncognito.com/logout');
    expect(Object.fromEntries(url.searchParams)).toEqual({ client_id: 'client-1', logout_uri: 'https://app.example.com/' });
  });
  it('signs a session for 12 hours and reads it back', () => {
    const auth = make(noFetch);
    const value = auth.sessionCookie({ sub: 'user-1', email: 'user@example.com' });
    expect(verifyCookie(value, key, NOW_MS)).toEqual({ sub: 'user-1', email: 'user@example.com', exp: NOW_MS + 12 * 3600 * 1000 });
    expect(auth.userFromCookie(value)).toEqual({ sub: 'user-1', email: 'user@example.com' });
    expect(auth.userFromCookie(undefined)).toBeNull();
  });
  it('keeps the state and the verifier of a login attempt in a signed value for 10 minutes', () => {
    const attempt = make(noFetch).startLogin();
    expect(createHash('sha256').update(attempt.verifier).digest('base64url')).toBe(attempt.challenge);
    expect(make(noFetch).loginFromCookie(attempt.cookie)).toEqual({ state: attempt.state, verifier: attempt.verifier });
    const later = createAuth({ config, cookieKey: key, fetchImpl: noFetch, verifyIdToken: async () => ({ sub: '', email: '' }), now: () => NOW_MS + 600_000 });
    expect(later.loginFromCookie(attempt.cookie)).toBeNull();
    expect(make(noFetch).loginFromCookie(make(noFetch).sessionCookie({ sub: 'u', email: 'e' }))).toBeNull();
  });
});

describe('createIdTokenVerifier', () => {
  const issuer = 'https://cognito-idp.ap-northeast-2.amazonaws.com/ap-northeast-2_AbCdEfGhI';
  async function setup() {
    const { publicKey, privateKey } = await generateKeyPair('RS256');
    const jwks = createLocalJWKSet({ keys: [{ ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' }] });
    const verify = createIdTokenVerifier({ region: 'ap-northeast-2', userPoolId: 'ap-northeast-2_AbCdEfGhI', clientId: 'client-1', jwks });
    const token = (claims: Record<string, unknown>, o: { audience?: string; issuer?: string } = {}) =>
      new SignJWT(claims).setProtectedHeader({ alg: 'RS256', kid: 'k1' }).setIssuer(o.issuer ?? issuer).setAudience(o.audience ?? 'client-1')
        .setSubject('user-1').setIssuedAt().setExpirationTime('5m').sign(privateKey);
    return { verify, token };
  }
  it('returns sub and email of a valid ID token', async () => {
    const { verify, token } = await setup();
    expect(await verify(await token({ token_use: 'id', email: 'user@example.com' }))).toEqual({ sub: 'user-1', email: 'user@example.com' });
  });
  it('uses the user name when the token has no email', async () => {
    const { verify, token } = await setup();
    expect(await verify(await token({ token_use: 'id', 'cognito:username': 'demo' }))).toEqual({ sub: 'user-1', email: 'demo' });
  });
  it('rejects an access token, another audience and another issuer', async () => {
    const { verify, token } = await setup();
    await expect(verify(await token({ token_use: 'access' }))).rejects.toThrow();
    await expect(verify(await token({ token_use: 'id' }, { audience: 'other-client' }))).rejects.toThrow();
    await expect(verify(await token({ token_use: 'id' }, { issuer: 'https://example.com/pool' }))).rejects.toThrow();
  });
});
