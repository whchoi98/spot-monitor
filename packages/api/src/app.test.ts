import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MemoryObjectStore, MemoryTableStore } from '@spot-monitor/store';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.js';
import type { AppDeps } from './app.js';
import { signCookie } from './auth.js';
import { CHAT_DEFAULTS, type Config } from './config.js';
import { createVisitorPass } from './data/visitorPass.js';

const NOW = 1_797_700_000; // epoch seconds
const key = Buffer.alloc(32, 7);
const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; worker-src 'self'; manifest-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'";
const DOMAIN = 'x.auth.ap-northeast-2.amazoncognito.com';

let staticDir = '';
beforeAll(() => {
  staticDir = mkdtempSync(join(tmpdir(), 'spot-monitor-static-'));
  mkdirSync(join(staticDir, 'assets'));
  writeFileSync(join(staticDir, 'index.html'), '<!doctype html><title>Spot Monitor</title><div id="root"></div>');
  writeFileSync(join(staticDir, 'assets', 'x.js'), 'console.log(1);');
  writeFileSync(join(staticDir, 'sw.js'), '// service worker');
  writeFileSync(join(staticDir, 'manifest.webmanifest'), '{"name":"Spot Monitor"}');
});
afterAll(() => rmSync(staticDir, { recursive: true, force: true }));

const config = (over: Partial<Config> = {}): Config => ({
  port: 8080, region: 'ap-northeast-2', tableName: 't', bucketName: 'b', dataDir: null,
  cognito: { domain: DOMAIN, clientId: 'client-1', userPoolId: 'ap-northeast-2_AbCdEfGhI' },
  cookieKeySecretId: 'secret', publicBaseUrl: 'https://app.example.com', staticDir, devAuth: false, access: 'login', apiRequestsPerMinute: 240, logLevel: 'info', forecast: { perDay: 300, perVisitorHour: 10, perAddressDay: 20, cacheSec: 43_200, effort: 'low' }, chat: CHAT_DEFAULTS, ...over,
});
const make = (over: Partial<AppDeps> = {}) =>
  buildApp({ config: config(), objects: new MemoryObjectStore(), table: new MemoryTableStore(), cookieKey: key, now: () => NOW, ...over });
const sessionCookie = (over: object = {}) => signCookie({ sub: 'user-1', email: 'user@example.com', exp: (NOW + 3600) * 1000, ...over }, key);
const setCookies = (res: { headers: Record<string, unknown> }): string[] => [res.headers['set-cookie'] ?? []].flat().map(String);
const cookieValue = (res: { headers: Record<string, unknown> }, name: string): string => {
  const line = setCookies(res).find((c) => c.startsWith(`${name}=`));
  if (!line) throw new Error(`no ${name} cookie`);
  return line.slice(name.length + 1).split(';')[0] ?? '';
};

describe('health and session', () => {
  it('answers /healthz without a cookie', async () => {
    const res = await (await make()).inject({ method: 'GET', url: '/healthz' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });
  });
  it('answers /api/me without a cookie with 401 JSON', async () => {
    const res = await (await make()).inject({ method: 'GET', url: '/api/me' });
    expect(res.statusCode).toBe(401);
    expect(res.headers['content-type']).toMatch(/^application\/json/);
    expect(res.json()).toEqual({ error: 'unauthorized' });
  });
  it('answers /api/me with the user of a valid cookie', async () => {
    const res = await (await make()).inject({ method: 'GET', url: '/api/me', cookies: { sm_session: sessionCookie() } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ sub: 'user-1', email: 'user@example.com' });
  });
  it('refuses a tampered cookie and an expired one', async () => {
    const app = await make();
    const [body, mac] = sessionCookie().split('.');
    const forged = `${Buffer.from(JSON.stringify({ sub: 'admin', email: 'a@example.com', exp: (NOW + 3600) * 1000 })).toString('base64url')}.${mac}`;
    expect(body).toBeTruthy();
    expect((await app.inject({ method: 'GET', url: '/api/me', cookies: { sm_session: forged } })).statusCode).toBe(401);
    const expired = sessionCookie({ exp: NOW * 1000 });
    expect((await app.inject({ method: 'GET', url: '/api/me', cookies: { sm_session: expired } })).statusCode).toBe(401);
  });
  it('does not reach /api/me through another spelling of the path', async () => {
    const app = await make();
    for (const url of ['/API/me', '//api/me', '/api/me/', '/api/../api/me', '/api%2Fme']) {
      const res = await app.inject({ method: 'GET', url });
      expect([401, 403, 404], `${url} -> ${res.statusCode}`).toContain(res.statusCode);
    }
  });
  it('uses the development user for every request with devAuth', async () => {
    const app = await make({ config: config({ devAuth: true, cognito: null }) });
    expect((await app.inject({ method: 'GET', url: '/api/me' })).json()).toEqual({ sub: 'dev', email: 'dev@local' });
  });
});

describe('login', () => {
  it('redirects /auth/login to the hosted UI with PKCE and a state', async () => {
    const res = await (await make()).inject({ method: 'GET', url: '/auth/login' });
    expect(res.statusCode).toBe(302);
    const url = new URL(String(res.headers.location));
    expect(url.origin + url.pathname).toBe(`https://${DOMAIN}/oauth2/authorize`);
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('redirect_uri')).toBe('https://app.example.com/auth/callback');
    expect(url.searchParams.get('state')).toMatch(/^[\w-]{16,}$/);
    expect(url.searchParams.get('code_challenge')).toMatch(/^[\w-]{43}$/);
    const login = setCookies(res).find((c) => c.startsWith('sm_login='));
    expect(login).toMatch(/HttpOnly/);
    expect(login).toMatch(/Secure/);
    expect(login).toMatch(/SameSite=Lax/);
    expect(login).toMatch(/Max-Age=600/);
  });
  it('refuses a callback whose state differs from the login attempt', async () => {
    const app = await make();
    const login = await app.inject({ method: 'GET', url: '/auth/login' });
    const res = await app.inject({ method: 'GET', url: '/auth/callback?code=code-1&state=another', cookies: { sm_login: cookieValue(login, 'sm_login') } });
    expect(res.statusCode).toBe(400);
    expect(setCookies(res).some((c) => c.startsWith('sm_session='))).toBe(false);
  });
  it('refuses a callback without a login attempt', async () => {
    const res = await (await make()).inject({ method: 'GET', url: '/auth/callback?code=code-1&state=s' });
    expect(res.statusCode).toBe(400);
    expect(res.headers['content-type']).toMatch(/^text\/html/);
    expect(res.body).toContain('href="/auth/login"');
  });
  it('signs the user in after a valid callback', async () => {
    let tokenRequest: URLSearchParams | undefined;
    const app = await make({
      fetchImpl: async (input, init) => {
        expect(String(input)).toBe(`https://${DOMAIN}/oauth2/token`);
        tokenRequest = new URLSearchParams(String(init?.body));
        return new Response(JSON.stringify({ id_token: 'token-1' }), { status: 200 });
      },
      verifyIdToken: async (token) => {
        expect(token).toBe('token-1');
        return { sub: 'user-9', email: 'nine@example.com' };
      },
    });
    const login = await app.inject({ method: 'GET', url: '/auth/login' });
    const authorize = new URL(String(login.headers.location));
    const state = authorize.searchParams.get('state') ?? '';
    const res = await app.inject({
      method: 'GET', url: `/auth/callback?code=code-1&state=${encodeURIComponent(state)}`, cookies: { sm_login: cookieValue(login, 'sm_login') },
    });
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe('/');
    const verifier = tokenRequest?.get('code_verifier') ?? '';
    expect(createHash('sha256').update(verifier).digest('base64url')).toBe(authorize.searchParams.get('code_challenge'));
    expect(tokenRequest?.get('code')).toBe('code-1');
    const session = setCookies(res).find((c) => c.startsWith('sm_session='));
    expect(session).toMatch(/HttpOnly/);
    expect(session).toMatch(/Secure/);
    expect(session).toMatch(/SameSite=Lax/);
    expect(session).toMatch(/Path=\//);
    expect(session).toMatch(/Max-Age=43200/);
    expect(setCookies(res).find((c) => c.startsWith('sm_login='))).toMatch(/Max-Age=0/);
    const me = await app.inject({ method: 'GET', url: '/api/me', cookies: { sm_session: cookieValue(res, 'sm_session') } });
    expect(me.json()).toEqual({ sub: 'user-9', email: 'nine@example.com' });
  });
  it('answers 502 without a session when the token exchange fails', async () => {
    const app = await make({ fetchImpl: async () => new Response('{}', { status: 500 }), verifyIdToken: async () => ({ sub: 'x', email: 'x' }) });
    const login = await app.inject({ method: 'GET', url: '/auth/login' });
    const state = new URL(String(login.headers.location)).searchParams.get('state') ?? '';
    const res = await app.inject({ method: 'GET', url: `/auth/callback?code=c&state=${state}`, cookies: { sm_login: cookieValue(login, 'sm_login') } });
    expect(res.statusCode).toBe(502);
    expect(setCookies(res).some((c) => c.startsWith('sm_session=') && !/Max-Age=0/.test(c))).toBe(false);
  });
  it('clears the session and redirects to the hosted logout on /auth/logout', async () => {
    const res = await (await make()).inject({ method: 'GET', url: '/auth/logout', cookies: { sm_session: sessionCookie() } });
    expect(res.statusCode).toBe(302);
    const url = new URL(String(res.headers.location));
    expect(url.origin + url.pathname).toBe(`https://${DOMAIN}/logout`);
    expect(url.searchParams.get('logout_uri')).toBe('https://app.example.com/');
    expect(setCookies(res).find((c) => c.startsWith('sm_session='))).toMatch(/^sm_session=;.*Max-Age=0/);
  });
  it('skips the hosted UI with devAuth', async () => {
    const app = await make({ config: config({ devAuth: true, cognito: null }) });
    const login = await app.inject({ method: 'GET', url: '/auth/login' });
    expect([login.statusCode, login.headers.location]).toEqual([302, '/']);
    const logout = await app.inject({ method: 'GET', url: '/auth/logout' });
    expect([logout.statusCode, logout.headers.location]).toEqual([302, '/']);
  });
});

describe('response headers and static files', () => {
  it('sends the three security headers on every kind of response', async () => {
    const app = await make();
    const requests = [
      { url: '/healthz' }, { url: '/api/me' }, { url: '/api/nope' }, { url: '/auth/login' }, { url: '/auth/callback' },
      { url: '/gpu', headers: { accept: 'text/html' } }, { url: '/assets/x.js' }, { url: '/assets/missing.js' },
    ];
    for (const r of requests) {
      const res = await app.inject({ method: 'GET', ...r });
      expect(res.headers['content-security-policy'], r.url).toBe(CSP);
      expect(res.headers['x-content-type-options'], r.url).toBe('nosniff');
      expect(res.headers['referrer-policy'], r.url).toBe('same-origin');
    }
  });
  it('serves index.html for an unknown page path', async () => {
    const res = await (await make()).inject({ method: 'GET', url: '/gpu', headers: { accept: 'text/html,application/xhtml+xml' } });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/html/);
    expect(res.headers['cache-control']).toBe('no-cache');
    expect(res.body).toContain('<div id="root">');
  });
  it('serves index.html at / without a cache lifetime', async () => {
    const res = await (await make()).inject({ method: 'GET', url: '/' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-cache');
  });
  it('answers an unknown API path with 404 JSON, never index.html', async () => {
    const res = await (await make()).inject({ method: 'GET', url: '/api/nope', headers: { accept: 'text/html' } });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'not-found' });
  });
  it('answers a missing file and a request that does not accept HTML with 404', async () => {
    const app = await make();
    expect((await app.inject({ method: 'GET', url: '/assets/missing.js', headers: { accept: 'text/html' } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/gpu', headers: { accept: 'application/json' } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: '/gpu', headers: { accept: 'text/html' } })).statusCode).toBe(404);
  });
  it('caches hashed assets for a year and nothing else', async () => {
    const app = await make();
    expect((await app.inject({ method: 'GET', url: '/assets/x.js' })).headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect((await app.inject({ method: 'GET', url: '/sw.js' })).headers['cache-control']).toBe('no-cache');
    expect((await app.inject({ method: 'GET', url: '/manifest.webmanifest' })).headers['cache-control']).toBe('no-cache');
  });
  it('does not serve a file outside the static directory', async () => {
    const res = await (await make()).inject({ method: 'GET', url: '/..%2f..%2fetc/passwd' });
    expect(res.statusCode).toBe(404);
  });
  it('answers 404 JSON for a page path when the static directory does not exist', async () => {
    const app = await make({ config: config({ staticDir: join(staticDir, 'missing') }) });
    const res = await app.inject({ method: 'GET', url: '/gpu', headers: { accept: 'text/html' } });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'not-found' });
  });
});

describe('public access', () => {
  const open = (over: Partial<AppDeps> = {}) => make({ config: config({ access: 'public', cognito: null }), ...over });

  it('answers the API without a cookie and sets none', async () => {
    const res = await (await open()).inject({ method: 'GET', url: '/api/status' });
    expect(res.statusCode).toBe(200);
    expect(setCookies(res)).toEqual([]);
  });
  it('has no /api/me: nobody is signed in', async () => {
    const res = await (await open()).inject({ method: 'GET', url: '/api/me' });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'not-found' });
  });
  it('sends the login paths to the first page', async () => {
    const app = await open();
    for (const url of ['/auth/login', '/auth/callback?code=x&state=y', '/auth/logout']) {
      const res = await app.inject({ method: 'GET', url });
      expect(res.statusCode, url).toBe(302);
      expect(res.headers['location'], url).toBe('/');
    }
    expect(setCookies(await app.inject({ method: 'GET', url: '/auth/login' }))).toEqual([]);
  });
});

describe('request limit', () => {
  it('refuses after the number of requests a minute that the configuration allows', async () => {
    const app = await make({ config: config({ access: 'public', cognito: null, apiRequestsPerMinute: 2 }), now: () => NOW });
    const ask = () => app.inject({ method: 'GET', url: '/api/status', headers: { 'x-forwarded-for': '203.0.113.9, 10.0.0.5' } });
    expect((await ask()).statusCode).toBe(200);
    expect((await ask()).statusCode).toBe(200);
    expect((await ask()).statusCode).toBe(429);
  });

  it('writes one log line a minute for an address that is refused, however often it asks, and none for an answered request', async () => {
    const lines: Array<{ level: number; msg: string; address?: string }> = [];
    const clock = { now: NOW };
    const app = await make({
      config: config({ access: 'public', cognito: null, apiRequestsPerMinute: 2, logLevel: 'warn' }),
      now: () => clock.now,
      logger: { write: (line: string) => void lines.push(JSON.parse(line)) },
    });
    const ask = () => app.inject({ method: 'GET', url: '/api/status', headers: { 'x-forwarded-for': '198.51.100.7, 10.0.0.5' } });
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) statuses.push((await ask()).statusCode);
    expect(statuses).toEqual([200, 200, 429, 429, 429, 429]);
    const refusals = () => lines.filter((line) => line.msg === 'request limit reached');
    expect(refusals()).toMatchObject([{ level: 40, address: '198.51.100.7' }]);
    expect(lines.filter((line) => line.level < 40)).toEqual([]);
    clock.now += 60;
    for (let i = 0; i < 5; i++) await ask();
    expect(refusals().length).toBe(2);
  });
  it('logs each request behind the login', async () => {
    const lines: Array<{ msg: string }> = [];
    const app = await make({ logger: { write: (line: string) => void lines.push(JSON.parse(line)) } });
    await app.inject({ method: 'GET', url: '/healthz' });
    expect(lines.map((line) => line.msg)).toEqual(expect.arrayContaining(['incoming request', 'request completed']));
  });
  it('answers 429 with retry-after once an address has asked 240 times in a minute', async () => {
    const clock = { now: NOW };
    const app = await make({ config: config({ access: 'public', cognito: null }), now: () => clock.now });
    const ask = (forwarded: string) => app.inject({ method: 'GET', url: '/api/status', headers: { 'x-forwarded-for': forwarded } });
    const viewer = '203.0.113.9, 198.51.100.7, 10.0.0.5';
    for (let i = 0; i < 240; i++) expect((await ask(viewer)).statusCode).toBe(200);

    const refused = await ask(viewer);
    expect(refused.statusCode).toBe(429);
    expect(refused.json()).toEqual({ error: 'rate-limited' });
    const wait = Number(refused.headers['retry-after']);
    expect(wait).toBeGreaterThan(0);
    expect(wait).toBeLessThanOrEqual(60);

    // the value a client puts in front does not open another count
    expect((await ask('192.0.2.1, 198.51.100.7, 10.0.0.5')).statusCode).toBe(429);
    // another viewer is not held back
    expect((await ask('198.51.100.8, 10.0.0.5')).statusCode).toBe(200);
    // the next minute starts over
    clock.now += 60;
    expect((await ask(viewer)).statusCode).toBe(200);
  });
  it('leaves /healthz out of the count', async () => {
    const app = await make({ config: config({ access: 'public', cognito: null }) });
    for (let i = 0; i < 260; i++) expect((await app.inject({ method: 'GET', url: '/healthz' })).statusCode).toBe(200);
  });
});

describe('chat', () => {
  const ask = (app: Awaited<ReturnType<typeof make>>, text: string, cookies: Record<string, string> = {}) =>
    app.inject({
      method: 'POST',
      url: '/api/chat',
      headers: { 'x-spot-monitor': '1', 'x-visitor-pass': createVisitorPass({ key, now: () => NOW }).issue('1'.repeat(32)).pass },
      cookies,
      payload: { lang: 'en', turns: [{ role: 'user', text }] },
    });

  it('answers from the scripted model when the configuration asks for it', async () => {
    const app = await make({ config: config({ access: 'public', cognito: null, chat: { ...CHAT_DEFAULTS, fakeModel: true } }) });
    const searched = await ask(app, 'What is the lowest price?');
    expect(searched.statusCode).toBe(200);
    expect(searched.body).toContain('event: status\ndata: {"phase":"tool","tool":"search_instances"}\n\n');
    expect(searched.body).toMatch(/event: done\ndata: \{"stop":"end","dataAt":null,"calls":2\}\n\n$/);
    const plain = await ask(app, 'hello');
    expect(plain.body).not.toContain('"phase":"tool"');
    expect(plain.body).toMatch(/event: done\ndata: \{"stop":"end","dataAt":null,"calls":1\}\n\n$/);
    await app.close();
  });
  it('builds the model of the configuration without asking it anything', async () => {
    // no credentials and no network in a test: an app that was only built has made no call
    const app = await make({ config: config({ access: 'public', cognito: null }) });
    expect((await app.inject({ method: 'GET', url: '/api/status' })).statusCode).toBe(200);
    await app.close();
  });
  it('is behind the login like the rest of the API', async () => {
    const app = await make({ chatModel: { stream: () => { throw new Error('asked without a session'); } } });
    const res = await ask(app, 'hello');
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: 'unauthorized' });
    await app.close();
  });
});
