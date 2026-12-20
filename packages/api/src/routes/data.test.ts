import { gunzipSync } from 'node:zlib';
import type { InstanceCatalog, InstanceSpec, RegionSnapshot, Rollout, ScoreConfigState, SeriesPoint, SeriesResponse, StatusResponse } from '@spot-monitor/shared';
import {
  INSTANCE_CATALOG_KEY, MemoryObjectStore, MemoryTableStore, PK_COLLECT, PK_SCORE_CONFIG, SK_ROLLOUT, priceSeriesPk, scoreSeriesPk, snapshotKey, writeJsonGz,
} from '@spot-monitor/store';
import type { ObjectStore } from '@spot-monitor/store';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import type { Config } from '../config.js';
import { ObjectCache, cacheKeys } from '../data/objectCache.js';

const R = 'ap-northeast-2';
const DAY19 = 1797638400; // 2026-12-19T00:00:00Z
const NOW = DAY19 + 12 * 3600;
const spec = (type: string, gpu: boolean): InstanceSpec => {
  const [family = '', size = ''] = type.split('.');
  return { type, family, size, vcpu: 4, memMiB: 16384, arch: ['x86_64'], gpu: gpu ? { name: 'L40S', maker: 'NVIDIA', count: 1, memMiBEach: 45776, memMiBTotal: 45776 } : null };
};
const catalog: InstanceCatalog = {
  builtAt: NOW - 3600,
  specs: { 'g6e.4xlarge': spec('g6e.4xlarge', true), 'm7g.large': spec('m7g.large', false), 'm7g.xlarge': spec('m7g.xlarge', false) },
  regions: {
    [R]: {
      azs: { 'apne2-az1': 'ap-northeast-2a', 'apne2-az2': 'ap-northeast-2b', 'apne2-az3': 'ap-northeast-2c' },
      offerings: { 'g6e.4xlarge': ['apne2-az1', 'apne2-az3'], 'm7g.large': ['apne2-az1', 'apne2-az2', 'apne2-az3'], 'm7g.xlarge': ['apne2-az1'] },
      onDemand: {},
    },
  },
};
const snapshot: RegionSnapshot = {
  region: R, builtAt: NOW - 120, pricesAt: NOW - 120, scoresAt: null, advisorAt: null, catalogAt: NOW - 3600, scoreConfigs: {},
  types: [{ type: 'g6e.4xlarge', od: 3, interruption: null, scoreConfigId: null, azs: [{ az: 'ap-northeast-2a', azId: 'apne2-az1', spot: 1.1, spotAt: NOW - 500, score: null, scoreAt: null }] }],
};
const config = (over: Partial<Config> = {}): Config => ({
  port: 8080, region: R, tableName: null, bucketName: null, dataDir: null, cognito: null, cookieKeySecretId: null,
  publicBaseUrl: 'http://localhost:8080', staticDir: '/nonexistent', devAuth: true, ...over,
});

async function setup(o: { snapshot?: boolean; catalog?: boolean; store?: (inner: MemoryObjectStore) => ObjectStore; config?: Partial<Config> } = {}) {
  const inner = new MemoryObjectStore();
  const table = new MemoryTableStore();
  const clock = { now: NOW };
  let etag = '';
  if (o.catalog !== false) await writeJsonGz(inner, INSTANCE_CATALOG_KEY, catalog, { 'built-at': String(catalog.builtAt) });
  if (o.snapshot !== false) etag = (await writeJsonGz(inner, snapshotKey(R), snapshot, { 'built-at': String(snapshot.builtAt) })).etag;
  const objects = o.store ? o.store(inner) : inner;
  const cache = new ObjectCache(objects, cacheKeys(), () => clock.now);
  await cache.refresh();
  const app = await buildApp({ config: config(o.config), objects, table, cookieKey: Buffer.alloc(32, 1), now: () => clock.now, cache });
  return { app, inner, table, cache, clock, etag };
}
const get = (app: Awaited<ReturnType<typeof setup>>['app'], url: string, headers: Record<string, string> = {}) =>
  app.inject({ method: 'GET', url, headers: { 'accept-encoding': 'gzip', ...headers } });

describe('GET /api/snapshot/:region', () => {
  it('sends the stored gzip body with its ETag and age', async () => {
    const { app, etag } = await setup();
    const res = await get(app, `/api/snapshot/${R}`);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-encoding']).toBe('gzip');
    expect(res.headers['content-type']).toMatch(/^application\/json/);
    expect(res.headers.etag).toBe(`"${etag}"`);
    expect(res.headers['cache-control']).toBe('private, no-cache');
    expect(res.headers['x-data-age']).toBe('120');
    expect(res.headers.vary).toMatch(/accept-encoding/i);
    expect(JSON.parse(gunzipSync(res.rawPayload).toString('utf8'))).toEqual(snapshot);
  });
  it('answers 304 with an empty body when the browser has that version', async () => {
    const { app, etag } = await setup();
    for (const value of [`"${etag}"`, `W/"${etag}"`, `"other", "${etag}"`]) {
      const res = await get(app, `/api/snapshot/${R}`, { 'if-none-match': value });
      expect(res.statusCode, value).toBe(304);
      expect(res.rawPayload.length).toBe(0);
      expect(res.headers.etag).toBe(`"${etag}"`);
    }
    expect((await get(app, `/api/snapshot/${R}`, { 'if-none-match': '"other"' })).statusCode).toBe(200);
  });
  it('sends plain JSON to a client that does not accept gzip', async () => {
    const { app } = await setup();
    for (const accept of ['identity', 'gzip;q=0, identity']) {
      const res = await get(app, `/api/snapshot/${R}`, { 'accept-encoding': accept });
      expect(res.statusCode).toBe(200);
      expect(res.headers['content-encoding']).toBeUndefined();
      expect(res.json()).toEqual(snapshot);
    }
  });
  it('answers 404 for a region outside the list', async () => {
    const res = await get((await setup()).app, '/api/snapshot/eu-west-1');
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'unknown-region' });
  });
  it('answers 503 until the first snapshot exists, while /healthz stays 200', async () => {
    const { app } = await setup({ snapshot: false });
    const res = await get(app, `/api/snapshot/${R}`);
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ error: 'snapshot-not-ready' });
    expect((await get(app, '/healthz')).statusCode).toBe(200);
  });
  it('keeps serving the last snapshot with a growing age when the store fails', async () => {
    let down = false;
    const { app, cache, clock, etag } = await setup({
      store: (inner) => ({
        get: async (key, opts) => {
          if (down) throw new Error('store is down');
          return inner.get(key, opts);
        },
        put: (key, body, meta) => inner.put(key, body, meta),
      }),
    });
    down = true;
    clock.now = NOW + 600;
    await cache.refresh();
    const res = await get(app, `/api/snapshot/${R}`);
    expect(res.statusCode).toBe(200);
    expect(res.headers.etag).toBe(`"${etag}"`);
    expect(res.headers['x-data-age']).toBe('720');
    expect((await get(app, '/healthz')).statusCode).toBe(200);
  });
  it('sends the new version after a refresh that found a changed object', async () => {
    const { app, inner, cache, clock } = await setup();
    const next = { ...snapshot, builtAt: NOW + 60 };
    const { etag } = await writeJsonGz(inner, snapshotKey(R), next, { 'built-at': String(next.builtAt) });
    clock.now = NOW + 70;
    await cache.refresh();
    const res = await get(app, `/api/snapshot/${R}`);
    expect(res.headers.etag).toBe(`"${etag}"`);
    expect(res.headers['x-data-age']).toBe('10');
  });
});

describe('GET /api/catalog/instances', () => {
  it('sends the catalog with the same headers', async () => {
    const res = await get((await setup()).app, '/api/catalog/instances');
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-encoding']).toBe('gzip');
    expect(res.headers['cache-control']).toBe('private, no-cache');
    expect(res.headers['x-data-age']).toBe('3600');
    expect(JSON.parse(gunzipSync(res.rawPayload).toString('utf8'))).toEqual(catalog);
  });
  it('answers 503 until the catalog exists', async () => {
    const res = await get((await setup({ catalog: false })).app, '/api/catalog/instances');
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ error: 'catalog-not-ready' });
  });
});

describe('GET /api/series', () => {
  const pricePk = (az: string) => priceSeriesPk(R, 'g6e.4xlarge', az);

  it('returns the price points of each offered AZ, ascending across the days', async () => {
    const { app, table } = await setup();
    await table.putDays([
      { pk: pricePk('ap-northeast-2a'), day: '2026-12-18', points: [[DAY19 - 7200, 1.0], [DAY19 - 3600, 1.2]] },
      { pk: pricePk('ap-northeast-2a'), day: '2026-12-19', points: [[DAY19 + 600, 1.1]] },
      { pk: pricePk('ap-northeast-2c'), day: '2026-12-19', points: [[DAY19 + 900, 2.0]] },
      { pk: pricePk('ap-northeast-2b'), day: '2026-12-19', points: [[DAY19 + 900, 9.9]] },
    ]);
    const res = await get(app, `/api/series?kind=price&region=${R}&type=g6e.4xlarge&days=2`);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      kind: 'price', region: R, type: 'g6e.4xlarge', days: 2,
      series: [
        { az: 'ap-northeast-2a', azId: 'apne2-az1', points: [[DAY19 - 7200, 1.0], [DAY19 - 3600, 1.2], [DAY19 + 600, 1.1]] },
        { az: 'ap-northeast-2c', azId: 'apne2-az3', points: [[DAY19 + 900, 2.0]] },
      ],
    } satisfies SeriesResponse);
  });
  it('starts each series with the last point before the window, and drops the older ones', async () => {
    const { app, table } = await setup();
    await table.putDays([
      { pk: pricePk('ap-northeast-2a'), day: '2026-12-10', points: [[DAY19 - 9 * 86400, 0.7], [DAY19 - 9 * 86400 + 60, 0.8]] },
      { pk: pricePk('ap-northeast-2a'), day: '2026-12-19', points: [[DAY19 + 600, 1.1]] },
      { pk: pricePk('ap-northeast-2c'), day: '2026-12-01', points: [[DAY19 - 18 * 86400, 2.5]] },
    ]);
    const body = (await get(app, `/api/series?kind=price&region=${R}&type=g6e.4xlarge&days=1`)).json<SeriesResponse>();
    expect(body.series[0]!.points).toEqual([[DAY19 - 9 * 86400 + 60, 0.8], [DAY19 + 600, 1.1]]);
    expect(body.series[1]!.points).toEqual([[DAY19 - 18 * 86400, 2.5]]);
  });
  it('drops a point that was stored twice', async () => {
    const { app, table } = await setup();
    await table.putDays([{ pk: pricePk('ap-northeast-2a'), day: '2026-12-19', points: [[DAY19 + 600, 1.1], [DAY19 + 900, 1.3], [DAY19 + 600, 1.1], [DAY19 + 900, 1.3]] }]);
    const body = (await get(app, `/api/series?kind=price&region=${R}&type=g6e.4xlarge`)).json<SeriesResponse>();
    expect(body.days).toBe(14);
    expect(body.series[0]!.points).toEqual([[DAY19 + 600, 1.1], [DAY19 + 900, 1.3]]);
  });
  it('reads the score series of a GPU type from its offered AZs', async () => {
    const { app, table } = await setup();
    await table.putDays([
      { pk: scoreSeriesPk(R, 't:g6e.4xlarge', 'apne2-az1'), day: '2026-12-19', points: [[DAY19 + 300, 9], [DAY19 + 2100, 7]] },
      { pk: scoreSeriesPk(R, 't:g6e.4xlarge', 'apne2-az2'), day: '2026-12-19', points: [[DAY19 + 300, 1]] },
    ]);
    const res = await get(app, `/api/series?kind=score&region=${R}&config=${encodeURIComponent('t:g6e.4xlarge')}`);
    expect(res.json()).toEqual({
      kind: 'score', region: R, config: 't:g6e.4xlarge', days: 14,
      series: [
        { az: 'ap-northeast-2a', azId: 'apne2-az1', points: [[DAY19 + 300, 9], [DAY19 + 2100, 7]] },
        { az: 'ap-northeast-2c', azId: 'apne2-az3', points: [] },
      ],
    });
  });
  it('reads the score series of a family from the AZs that offer one of its types', async () => {
    const { app, table } = await setup();
    await table.putDays([{ pk: scoreSeriesPk(R, 'f:m7g', 'apne2-az2'), day: '2026-12-19', points: [[DAY19 + 300, 8]] }]);
    const body = (await get(app, `/api/series?kind=score&region=${R}&config=f:m7g`)).json<SeriesResponse>();
    expect(body.series.map((s) => [s.azId, s.points.length])).toEqual([['apne2-az1', 0], ['apne2-az2', 1], ['apne2-az3', 0]]);
  });
  it('refuses values outside the allowed ranges and formats', async () => {
    const { app } = await setup();
    const bad = [
      `kind=price&region=${R}&type=g6e.4xlarge&days=0`,
      `kind=price&region=${R}&type=g6e.4xlarge&days=91`,
      `kind=price&region=${R}&type=g6e.4xlarge&days=1.5`,
      `kind=x&region=${R}&type=g6e.4xlarge`,
      `kind=price&region=${R}&type=${encodeURIComponent('../x')}`,
      `kind=price&region=${R}`,
      `kind=price&region=eu-west-1&type=g6e.4xlarge`,
      `kind=price&region=${R}&type=g6e.4xlarge&type=m7g.large`,
      `kind=score&region=${R}&config=x`,
      `kind=score&region=${R}&type=g6e.4xlarge`,
    ];
    for (const query of bad) {
      const res = await get(app, `/api/series?${query}`);
      expect(res.statusCode, query).toBe(400);
      expect(res.json()).toEqual({ error: 'bad-request' });
    }
  });
  it('returns empty series for an offered type without stored points, and none for an unknown type', async () => {
    const { app } = await setup();
    const known = (await get(app, `/api/series?kind=price&region=${R}&type=m7g.xlarge`)).json<SeriesResponse>();
    expect(known.series).toEqual([{ az: 'ap-northeast-2a', azId: 'apne2-az1', points: [] }]);
    const unknown = await get(app, `/api/series?kind=price&region=${R}&type=zz9.large`);
    expect(unknown.statusCode).toBe(200);
    expect(unknown.json<SeriesResponse>().series).toEqual([]);
  });
  it('thins a long series to 2,000 points and keeps the last one', async () => {
    const { app, table } = await setup();
    const points: SeriesPoint[] = Array.from({ length: 5000 }, (_, i) => [DAY19 - 86400 + i * 10, 1 + i / 10000]);
    await table.putDays([{ pk: pricePk('ap-northeast-2a'), day: '2026-12-18', points }]);
    const body = (await get(app, `/api/series?kind=price&region=${R}&type=g6e.4xlarge&days=3`)).json<SeriesResponse>();
    const got = body.series[0]!.points;
    expect(got.length).toBeLessThanOrEqual(2000);
    expect(got.length).toBeGreaterThan(1000);
    expect(got[got.length - 1]).toEqual(points[points.length - 1]);
  });
  it('answers 503 until the catalog exists', async () => {
    const res = await get((await setup({ catalog: false })).app, `/api/series?kind=price&region=${R}&type=g6e.4xlarge`);
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ error: 'catalog-not-ready' });
  });
});

describe('GET /api/status', () => {
  const state = (s: ScoreConfigState['state'], types: string[], kind: 'type' | 'family' = 'type'): ScoreConfigState => ({
    kind, types, state: s, reason: s === 'skipped' ? 'fewer-than-3-sizes' : null, firstOkAt: null, lastOkAt: null, lastErrAt: null, lastErr: null, lastErrKind: null,
  });

  it('lists one job status per stored item with its expected interval', async () => {
    const { app, table } = await setup();
    const rollout: Rollout = { intervalSec: 3600, lastRunAt: NOW - 100, lastLimitErrAt: NOW - 5000, newDay: '2026-12-19', newCount: 40, gpuAllActiveAt: null, maxActive: null };
    await table.putItem(PK_COLLECT, SK_ROLLOUT, rollout);
    await table.putItem(PK_COLLECT, `prices#${R}`, { okAt: NOW - 60, count: 12, errAt: null, err: null });
    await table.putItem(PK_COLLECT, 'catalog#us-east-1', { okAt: null, count: null, errAt: NOW - 30, err: 'Error: boom' });
    await table.putItem(PK_COLLECT, 'advisor#all', { okAt: NOW - 7000, count: 3993, errAt: null, err: null });
    await table.putItem(PK_COLLECT, 'scores#all', { okAt: NOW - 100, count: 127, errAt: null, err: null });
    await table.putItem(PK_COLLECT, `backfill#${R}`, { okAt: NOW - 9000, count: 500, errAt: null, err: null });
    const body = (await get(app, '/api/status')).json<StatusResponse>();
    expect(body.now).toBe(NOW);
    expect(body.jobs).toEqual([
      { job: 'advisor', region: 'all', okAt: NOW - 7000, count: 3993, errAt: null, err: null, expectedIntervalSec: 21600 },
      { job: 'backfill', region: R, okAt: NOW - 9000, count: 500, errAt: null, err: null, expectedIntervalSec: 0 },
      { job: 'catalog', region: 'us-east-1', okAt: null, count: null, errAt: NOW - 30, err: 'Error: boom', expectedIntervalSec: 86400 },
      { job: 'prices', region: R, okAt: NOW - 60, count: 12, errAt: null, err: null, expectedIntervalSec: 600 },
      { job: 'scores', region: 'all', okAt: NOW - 100, count: 127, errAt: null, err: null, expectedIntervalSec: 3600 },
    ]);
    expect(body.scores).toMatchObject({ intervalSec: 3600, lastLimitErrAt: NOW - 5000, gpuAllActiveAt: null });
  });
  it('counts the score configurations by state, leaving out one whose type left the catalog', async () => {
    const { app, table } = await setup();
    await table.putItem(PK_SCORE_CONFIG, `${R}#t:g6e.4xlarge`, state('active', ['g6e.4xlarge']));
    await table.putItem(PK_SCORE_CONFIG, `${R}#f:m7g`, state('skipped', ['m7g.large', 'm7g.xlarge'], 'family'));
    await table.putItem(PK_SCORE_CONFIG, `${R}#t:g9z.xlarge`, state('pending', ['g9z.xlarge']));
    await table.putItem(PK_SCORE_CONFIG, 'us-east-1#t:g6e.4xlarge', state('pending', ['g6e.4xlarge']));
    const body = (await get(app, '/api/status')).json<StatusResponse>();
    expect(body.scores).toEqual({ active: 1, pending: 0, skipped: 1, total: 2, intervalSec: 1800, lastLimitErrAt: null, gpuAllActiveAt: null });
    expect(body.jobs).toEqual([]);
  });
  it('counts every stored configuration while the catalog is not loaded', async () => {
    const { app, table } = await setup({ catalog: false });
    await table.putItem(PK_SCORE_CONFIG, `${R}#t:g9z.xlarge`, state('pending', ['g9z.xlarge']));
    expect((await get(app, '/api/status')).json<StatusResponse>().scores).toMatchObject({ pending: 1, total: 1 });
  });
});

describe('session', () => {
  it('refuses every data route without a session', async () => {
    const { app } = await setup({ config: { devAuth: false, cognito: { domain: 'x.auth.ap-northeast-2.amazoncognito.com', clientId: 'c', userPoolId: 'ap-northeast-2_AbCdEfGhI' } } });
    for (const url of [`/api/snapshot/${R}`, '/api/catalog/instances', `/api/series?kind=price&region=${R}&type=g6e.4xlarge`, '/api/status', '/api/me']) {
      const res = await get(app, url);
      expect(res.statusCode, url).toBe(401);
      expect(res.json()).toEqual({ error: 'unauthorized' });
    }
  });
});
