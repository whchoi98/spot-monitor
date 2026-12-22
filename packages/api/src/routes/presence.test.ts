import { MemoryObjectStore, MemoryTableStore, PK_VISITOR_SEEN } from '@spot-monitor/store';
import type { PresenceResponse } from '@spot-monitor/shared';
import type { FastifyInstance } from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import { buildApp } from '../app.js';
import { CHAT_DEFAULTS, type Config } from '../config.js';
import { ObjectCache, cacheKeys } from '../data/objectCache.js';

const NOW = 1_797_700_000;
const config: Config = {
  port: 8080, region: 'ap-northeast-2', tableName: null, bucketName: null, dataDir: null, cognito: null, cookieKeySecretId: null,
  publicBaseUrl: 'http://localhost:8080', staticDir: '/nonexistent', devAuth: false, access: 'public', apiRequestsPerMinute: 240, logLevel: 'info',
  forecast: { perDay: 300, perVisitorHour: 10, perAddressDay: 20, cacheSec: 43_200, effort: 'low' }, chat: CHAT_DEFAULTS,
};

async function setup() {
  const objects = new MemoryObjectStore();
  const table = new MemoryTableStore();
  const clock = { now: NOW };
  const cache = new ObjectCache(objects, cacheKeys(), () => clock.now);
  const app = await buildApp({ config, objects, table, cookieKey: Buffer.alloc(32, 3), now: () => clock.now, cache });
  return { app, table, clock };
}

const PATH = '/api/presence';
const OWN = { 'x-spot-monitor': '1', 'sec-fetch-site': 'same-origin' };

/** A first visit: the cookie the app hands out. */
async function arrive(app: FastifyInstance, headers: Record<string, string> = {}): Promise<{ cookie: string; body: PresenceResponse; line: string }> {
  const res = await app.inject({ method: 'GET', url: PATH, headers });
  expect(res.statusCode).toBe(200);
  const line = [res.headers['set-cookie'] ?? []].flat().map(String).find((c) => c.startsWith('sm_visitor=')) ?? '';
  return { cookie: line.slice('sm_visitor='.length).split(';')[0] ?? '', body: res.json<PresenceResponse>(), line };
}
const beat = (app: FastifyInstance, cookie: string | null, headers: Record<string, string> = OWN) =>
  app.inject({ method: 'POST', url: PATH, headers, ...(cookie === null ? {} : { cookies: { sm_visitor: cookie } }) });

describe('/api/presence', () => {
  it('hands a new browser a signed cookie for this path only, and counts nobody yet', async () => {
    const { app } = await setup();
    const { cookie, body, line } = await arrive(app);
    expect(cookie).toMatch(/^v1\.\d+\.[0-9a-f]{32}\.[A-Za-z0-9_-]{43}$/);
    expect(line).toContain('Path=/api/presence');
    expect(line).toContain('HttpOnly');
    expect(line).toContain('Secure');
    expect(line).toContain('SameSite=Lax');
    expect(line).toContain(`Max-Age=${365 * 86400}`);
    expect(body).toEqual({ active: 0, total: 0, since: null, asOf: NOW, windowSec: 90 });
  });
  it('keeps the cookie a browser already has', async () => {
    const { app } = await setup();
    const { cookie } = await arrive(app);
    const res = await app.inject({ method: 'GET', url: PATH, cookies: { sm_visitor: cookie } });
    expect(res.headers['set-cookie']).toBeUndefined();
    expect(res.headers['cache-control']).toBe('no-store');
  });
  it('counts a browser once, however often it signals', async () => {
    const { app, clock } = await setup();
    const { cookie } = await arrive(app);
    const first = await beat(app, cookie);
    expect(first.statusCode).toBe(200);
    expect(first.headers['cache-control']).toBe('no-store');
    expect(first.json()).toEqual({ active: 1, total: 1, since: NOW, asOf: NOW, windowSec: 90 });
    clock.now += 30;
    expect((await beat(app, cookie)).json()).toMatchObject({ active: 1, total: 1 });
    clock.now += 30;
    expect((await beat(app, cookie)).json()).toMatchObject({ active: 1, total: 1, since: NOW });
  });
  it('counts another browser as another visitor', async () => {
    const { app } = await setup();
    await beat(app, (await arrive(app)).cookie);
    expect((await beat(app, (await arrive(app)).cookie)).json()).toMatchObject({ active: 2, total: 2 });
  });
  it('stops counting a browser as online 90 seconds after its last signal, and keeps the total', async () => {
    const { app, clock } = await setup();
    const { cookie } = await arrive(app);
    await beat(app, cookie);
    clock.now += 89;
    expect((await app.inject({ method: 'GET', url: PATH, cookies: { sm_visitor: cookie } })).json()).toMatchObject({ active: 1, total: 1 });
    clock.now += 12;
    expect((await app.inject({ method: 'GET', url: PATH, cookies: { sm_visitor: cookie } })).json()).toMatchObject({ active: 0, total: 1 });
  });
  it('stores a hash of the visitor, never the cookie or an address', async () => {
    const { app, table } = await setup();
    const { cookie } = await arrive(app);
    await beat(app, cookie, { ...OWN, 'x-forwarded-for': '198.51.100.7, 10.0.0.5' });
    const seen = await table.queryItems(PK_VISITOR_SEEN);
    expect(seen).toHaveLength(1);
    const stored = JSON.stringify(seen);
    expect(stored).not.toContain(cookie.split('.')[2]);
    expect(stored).not.toContain('198.51.100.7');
    expect(seen[0]?.sk).toMatch(/^[0-9a-f]{32}$/);
  });
  it('refuses a signal without a cookie, with a forged one or with a cut one, and counts nothing', async () => {
    const { app } = await setup();
    const { cookie } = await arrive(app);
    const [version, issued, id, mac] = cookie.split('.');
    const other = `${version}.${issued}.${'0'.repeat(32)}.${mac}`;
    for (const value of [null, other, `${version}.${issued}.${id}`, 'x', `${version}.${Number(issued) + 999_999_999}.${id}.${mac}`]) {
      const res = await beat(app, value);
      expect(res.statusCode, String(value)).toBe(400);
      expect(res.json()).toEqual({ error: 'no-visitor' });
    }
    expect((await app.inject({ method: 'GET', url: PATH, cookies: { sm_visitor: cookie } })).json()).toMatchObject({ active: 0, total: 0 });
  });
  it('refuses a signal from another site', async () => {
    const { app } = await setup();
    const { cookie } = await arrive(app);
    expect((await beat(app, cookie, {})).statusCode).toBe(403);
    expect((await beat(app, cookie, { 'x-spot-monitor': '1', 'sec-fetch-site': 'cross-site' })).statusCode).toBe(403);
    expect((await beat(app, cookie, { 'x-spot-monitor': '1', 'sec-fetch-site': 'same-site' })).json()).toEqual({ error: 'cross-site' });
    // a client that sends no Sec-Fetch-Site (an older browser) is told apart by the header alone
    expect((await beat(app, cookie, { 'x-spot-monitor': '1' })).statusCode).toBe(200);
  });
  it('counts at most 30 new visitors of one address in an hour', async () => {
    const { app, clock } = await setup();
    const from = { ...OWN, 'x-forwarded-for': '198.51.100.7, 10.0.0.5' };
    for (let i = 0; i < 31; i++) await beat(app, (await arrive(app)).cookie, from);
    expect((await arrive(app)).body).toMatchObject({ active: 30, total: 30 });
    // another address is counted, and so is the first one in the next hour
    await beat(app, (await arrive(app)).cookie, { ...OWN, 'x-forwarded-for': '198.51.100.8, 10.0.0.5' });
    clock.now += 3600;
    await beat(app, (await arrive(app)).cookie, from);
    expect((await arrive(app)).body).toMatchObject({ total: 32 });
  });
  it('holds the limit of one address when its new visitors arrive together', async () => {
    const { app } = await setup();
    const sender = { ...OWN, 'x-forwarded-for': '198.51.100.7, 10.0.0.5' };
    const cookies = await Promise.all(Array.from({ length: 100 }, async () => (await arrive(app)).cookie));
    const answers = await Promise.all(cookies.map((cookie) => beat(app, cookie, sender)));
    expect(answers.every((res) => res.statusCode === 200)).toBe(true);
    expect((await arrive(app)).body).toMatchObject({ active: 30, total: 30 });
  });
  it('holds the limit of the Pod when new visitors of many addresses arrive together', async () => {
    const { app } = await setup();
    const cookies = await Promise.all(Array.from({ length: 200 }, async () => (await arrive(app)).cookie));
    await Promise.all(cookies.map((cookie, i) => beat(app, cookie, { ...OWN, 'x-forwarded-for': `198.51.${100 + (i >> 7)}.${i & 127}, 10.0.0.5` })));
    expect((await arrive(app)).body).toMatchObject({ active: 120, total: 120 });
  });
  it('gives the place of a visitor back when the table already knows it: a returning browser does not use up the limit', async () => {
    const first = await setup();
    const sender = { ...OWN, 'x-forwarded-for': '198.51.100.7, 10.0.0.5' };
    const known = await Promise.all(Array.from({ length: 40 }, async () => (await arrive(first.app)).cookie));
    // another Pod with the same key and the same table: it has never met these 40 browsers
    const cache = new ObjectCache(new MemoryObjectStore(), cacheKeys(), () => NOW);
    const second = await buildApp({ config, objects: new MemoryObjectStore(), table: first.table, cookieKey: Buffer.alloc(32, 3), now: () => first.clock.now, cache });
    for (const cookie of known.slice(0, 30)) await beat(first.app, cookie, sender);
    for (const cookie of known.slice(0, 30)) await beat(second, cookie, sender);
    expect((await arrive(second)).body).toMatchObject({ total: 30 });
    // the 30 returning browsers took no place: 10 new ones of the same address are still counted here
    await Promise.all(known.slice(30).map((cookie) => beat(second, cookie, sender)));
    expect((await arrive(second)).body).toMatchObject({ total: 40 });
  });
  it('answers 503 to a read as well when the table fails', async () => {
    const { app, table } = await setup();
    vi.spyOn(table, 'getItem').mockRejectedValue(new Error('table is down'));
    const res = await app.inject({ method: 'GET', url: PATH });
    expect(res.statusCode).toBe(503);
    expect(res.headers['retry-after']).toBe('5');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.json()).toEqual({ error: 'presence-unavailable' });
  });
  it('answers 503 with retry-after when the table fails, and invents no numbers', async () => {
    const { app, table } = await setup();
    const { cookie } = await arrive(app);
    vi.spyOn(table, 'putItemIfAbsent').mockRejectedValue(new Error('table is down'));
    const res = await beat(app, cookie);
    expect(res.statusCode).toBe(503);
    expect(res.headers['retry-after']).toBe('5');
    expect(res.json()).toEqual({ error: 'presence-unavailable' });
  });
});

describe('POST /api/presence/pass', () => {
  const PASS = '/api/presence/pass';
  const ask = (app: FastifyInstance, cookie: string | null, headers: Record<string, string> = OWN) =>
    app.inject({ method: 'POST', url: PASS, headers, ...(cookie === null ? {} : { cookies: { sm_visitor: cookie } }) });

  it('hands a browser that holds the visitor cookie a pass for ten minutes, and sets no cookie', async () => {
    const { app } = await setup();
    const { cookie } = await arrive(app);
    const res = await ask(app, cookie);
    expect(res.statusCode).toBe(200);
    expect(res.headers['set-cookie']).toBeUndefined();
    expect(res.headers['cache-control']).toBe('no-store');
    const body = res.json<{ pass: string; exp: number }>();
    expect(Object.keys(body).sort()).toEqual(['exp', 'pass']);
    expect(body.exp).toBe(NOW + 600);
    expect(body.pass).toMatch(/^p1\.\d+\.[0-9a-f]{32}\.[A-Za-z0-9_-]{43}$/);
    // the pass names the hash the table stores, never the id inside the cookie
    expect(body.pass).not.toContain(cookie.split('.')[2]);
  });
  it('names the same visitor as the count does', async () => {
    const { app, table } = await setup();
    const { cookie } = await arrive(app);
    await beat(app, cookie);
    const seen = await table.queryItems(PK_VISITOR_SEEN);
    expect((await ask(app, cookie)).json<{ pass: string }>().pass.split('.')[2]).toBe(seen[0]?.sk);
  });
  it('refuses a browser without a visitor cookie, or with a forged or cut one', async () => {
    const { app } = await setup();
    const { cookie } = await arrive(app);
    const [version, issued, id, mac] = cookie.split('.');
    for (const value of [null, `${version}.${issued}.${'0'.repeat(32)}.${mac}`, `${version}.${issued}.${id}`, 'x']) {
      const res = await ask(app, value);
      expect(res.statusCode, String(value)).toBe(401);
      expect(res.json()).toEqual({ error: 'visitor' });
      expect(res.headers['set-cookie']).toBeUndefined();
    }
  });
  it('refuses a request from another site before it looks at the cookie', async () => {
    const { app } = await setup();
    const { cookie } = await arrive(app);
    expect((await ask(app, cookie, {})).statusCode).toBe(403);
    expect((await ask(app, cookie, { 'sec-fetch-site': 'same-origin' })).statusCode).toBe(403);
    expect((await ask(app, cookie, { 'x-spot-monitor': '1', 'sec-fetch-site': 'cross-site' })).statusCode).toBe(403);
    expect((await ask(app, cookie, { 'x-spot-monitor': '1', 'sec-fetch-site': 'same-site' })).json()).toEqual({ error: 'cross-site' });
    expect((await ask(app, null, {})).json()).toEqual({ error: 'cross-site' });
    // a client that sends no Sec-Fetch-Site (an older browser) is told apart by the header alone
    expect((await ask(app, cookie, { 'x-spot-monitor': '1' })).statusCode).toBe(200);
  });
  it('writes nothing to the table', async () => {
    const { app, table } = await setup();
    const { cookie } = await arrive(app);
    const writes = [vi.spyOn(table, 'putItem'), vi.spyOn(table, 'putItemIfAbsent'), vi.spyOn(table, 'addToItem')];
    expect((await ask(app, cookie)).statusCode).toBe(200);
    for (const write of writes) expect(write).not.toHaveBeenCalled();
  });
  it('has no GET', async () => {
    const { app } = await setup();
    expect((await app.inject({ method: 'GET', url: PASS })).statusCode).toBe(404);
  });
});
