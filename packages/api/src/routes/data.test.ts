import { gunzipSync } from 'node:zlib';
import { REGION_SCORE_KEY } from '@spot-monitor/shared';
import type { InstanceCatalog, InstanceSpec, ModelCatalog, RegionSnapshot, Rollout, ScoreConfigState, SeriesPoint, SeriesResponse, StatusResponse } from '@spot-monitor/shared';
import {
  INSTANCE_CATALOG_KEY, MODEL_CATALOG_KEY, MemoryObjectStore, MemoryTableStore, PK_CHAT_USAGE, PK_COLLECT, PK_SCORE_CONFIG, SK_ROLLOUT, chatUsageSk, priceSeriesPk, scoreSeriesPk, snapshotKey,
  writeJsonGz,
} from '@spot-monitor/store';
import type { ObjectStore } from '@spot-monitor/store';
import { describe, expect, it, vi } from 'vitest';
import { buildApp } from '../app.js';
import { CHAT_DEFAULTS, type Config } from '../config.js';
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
  publicBaseUrl: 'http://localhost:8080', staticDir: '/nonexistent', devAuth: true, access: 'login', apiRequestsPerMinute: 240, logLevel: 'info', forecast: { perDay: 300, perVisitorHour: 10, perAddressDay: 20, cacheSec: 43_200, effort: 'low' }, chat: CHAT_DEFAULTS, ...over,
});

async function setup(o: { snapshot?: boolean; catalog?: boolean; use?: InstanceCatalog; store?: (inner: MemoryObjectStore) => ObjectStore; config?: Partial<Config>; log?: (line: string) => void } = {}) {
  const inner = new MemoryObjectStore();
  const table = new MemoryTableStore();
  const clock = { now: NOW };
  let etag = '';
  const stored = o.use ?? catalog;
  if (o.catalog !== false) await writeJsonGz(inner, INSTANCE_CATALOG_KEY, stored, { 'built-at': String(stored.builtAt) });
  if (o.snapshot !== false) etag = (await writeJsonGz(inner, snapshotKey(R), snapshot, { 'built-at': String(snapshot.builtAt) })).etag;
  const objects = o.store ? o.store(inner) : inner;
  const cache = new ObjectCache(objects, cacheKeys(), () => clock.now);
  await cache.refresh();
  const app = await buildApp({ config: config(o.config), objects, table, cookieKey: Buffer.alloc(32, 1), now: () => clock.now, cache, ...(o.log ? { logger: { write: o.log } } : {}) });
  return { app, inner, table, cache, clock, etag };
}
const get = (app: Awaited<ReturnType<typeof setup>>['app'], url: string, headers: Record<string, string> = {}) =>
  app.inject({ method: 'GET', url, headers: { 'accept-encoding': 'gzip', ...headers } });
/** The headers of a request that came through CloudFront and the load balancer from this viewer. */
const from = (viewer: string): Record<string, string> => ({ 'x-forwarded-for': `${viewer}, 10.0.0.5` });
/** A catalog with `n` more types, m7g.s1 to m7g.s<n>, each offered in one AZ. */
const wide = (n: number): InstanceCatalog => {
  const names = Array.from({ length: n }, (_, i) => `m7g.s${i + 1}`);
  const region = catalog.regions[R]!;
  return {
    ...catalog,
    specs: { ...catalog.specs, ...Object.fromEntries(names.map((name) => [name, spec(name, false)])) },
    regions: { [R]: { ...region, offerings: { ...region.offerings, ...Object.fromEntries(names.map((name) => [name, ['apne2-az1']])) } } },
  };
};
const priceOf = (type: string, days = 14): string => `/api/series?kind=price&region=${R}&type=${type}&days=${days}`;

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

describe('GET /api/catalog/models', () => {
  const models: ModelCatalog = {
    builtAt: NOW - 7200,
    models: [{
      id: 'a/b', name: 'B', params: 7_000_000_000, arch: null, gated: false, fetchedAt: NOW - 7200,
      variants: [{ id: 'orig', label: 'BF16', format: 'safetensors', repo: 'a/b', bytes: 14_000_000_000, bitsPerParam: 16 }],
    }],
    skipped: [],
  };
  const withModels = async (o: Parameters<typeof setup>[0] = {}) => {
    const s = await setup(o);
    const { etag } = await writeJsonGz(s.inner, MODEL_CATALOG_KEY, models, { 'built-at': String(models.builtAt) });
    await s.cache.refresh();
    return { ...s, modelsEtag: etag };
  };

  it('answers 503 until the model catalog exists', async () => {
    const res = await get((await setup()).app, '/api/catalog/models');
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ error: 'models-not-ready' });
  });
  it('sends the model catalog with its version and its age', async () => {
    const { app, modelsEtag } = await withModels();
    const res = await get(app, '/api/catalog/models');
    expect(res.statusCode).toBe(200);
    expect(res.headers['etag']).toBe(`"${modelsEtag.replaceAll('"', '')}"`);
    expect(res.headers['x-data-age']).toBe('7200');
    expect(res.headers['content-encoding']).toBe('gzip');
    expect(JSON.parse(gunzipSync(res.rawPayload).toString('utf8'))).toEqual(models);
  });
  it('answers 304 to a browser that has this version', async () => {
    const { app, modelsEtag } = await withModels();
    const res = await get(app, '/api/catalog/models', { 'if-none-match': modelsEtag });
    expect(res.statusCode).toBe(304);
    expect(res.rawPayload.length).toBe(0);
  });
  it('answers anyone on the public site', async () => {
    const { app } = await withModels({ config: { access: 'public', devAuth: false } });
    const res = await get(app, '/api/catalog/models');
    expect(res.statusCode).toBe(200);
    expect(res.headers['set-cookie']).toBeUndefined();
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
  it('reads the score series of a GPU type as one series for the region, leaving out the AZ series of the first scheme', async () => {
    const { app, table } = await setup();
    await table.putDays([
      { pk: scoreSeriesPk(R, 't:g6e.4xlarge', REGION_SCORE_KEY), day: '2026-12-19', points: [[DAY19 + 300, 9], [DAY19 + 2100, 7]] },
      { pk: scoreSeriesPk(R, 't:g6e.4xlarge', 'apne2-az1'), day: '2026-12-19', points: [[DAY19 + 300, 1]] },
    ]);
    const res = await get(app, `/api/series?kind=score&region=${R}&config=${encodeURIComponent('t:g6e.4xlarge')}`);
    expect(res.json()).toEqual({
      kind: 'score', region: R, config: 't:g6e.4xlarge', days: 14,
      series: [{ az: R, azId: REGION_SCORE_KEY, points: [[DAY19 + 300, 9], [DAY19 + 2100, 7]] }],
    });
  });
  it('reads the score series of a family', async () => {
    const { app, table } = await setup();
    await table.putDays([{ pk: scoreSeriesPk(R, 'f:m7g', REGION_SCORE_KEY), day: '2026-12-19', points: [[DAY19 + 300, 8]] }]);
    const body = (await get(app, `/api/series?kind=score&region=${R}&config=f:m7g`)).json<SeriesResponse>();
    expect(body.series).toEqual([{ az: R, azId: REGION_SCORE_KEY, points: [[DAY19 + 300, 8]] }]);
  });
  it('answers with one empty score series when nothing is stored for the configuration yet', async () => {
    const { app } = await setup();
    const body = (await get(app, `/api/series?kind=score&region=${R}&config=f:m7g`)).json<SeriesResponse>();
    expect(body.series).toEqual([{ az: R, azId: REGION_SCORE_KEY, points: [] }]);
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
  it('expects the models job once a day', async () => {
    const { app, table } = await setup();
    await table.putItem(PK_COLLECT, 'models#all', { okAt: NOW - 500, count: 30, errAt: null, err: null });
    const body = (await get(app, '/api/status')).json<StatusResponse>();
    expect(body.jobs).toEqual([{ job: 'models', region: 'all', okAt: NOW - 500, count: 30, errAt: null, err: null, expectedIntervalSec: 86400 }]);
  });
  it('does not list the rollout item of the first score scheme as a job', async () => {
    const { app, table } = await setup();
    await table.putItem(PK_COLLECT, 'scores#rollout', { intervalSec: 1800, lastRunAt: NOW - 9000, lastLimitErrAt: NOW - 90000, newDay: '2026-12-19', newCount: 40, gpuAllActiveAt: null, maxActive: null });
    await table.putItem(PK_COLLECT, 'scores#all', { okAt: NOW - 100, count: 40, errAt: null, err: null });
    const body = (await get(app, '/api/status')).json<StatusResponse>();
    expect(body.jobs.map((j) => `${j.job}#${j.region}`)).toEqual(['scores#all']);
    // the pace shown is that of the scheme in use, which has no item yet
    expect(body.scores).toMatchObject({ intervalSec: 1800, lastLimitErrAt: null });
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

describe('GET /api/status: the chat', () => {
  it('reports the questions and the model calls of today with the limit of the day', async () => {
    const { app, table } = await setup({ config: { chat: { ...CHAT_DEFAULTS, perDay: 50 } } });
    await table.putItem(PK_COLLECT, `prices#${R}`, { okAt: NOW - 60, count: 12, errAt: null, err: null });
    await table.addToItem(PK_CHAT_USAGE, chatUsageSk('2026-12-19'), 'questions', 3);
    await table.addToItem(PK_CHAT_USAGE, chatUsageSk('2026-12-19'), 'calls', 5);
    await table.addToItem(PK_CHAT_USAGE, chatUsageSk('2026-12-18'), 'questions', 40);
    const body = (await get(app, '/api/status')).json<StatusResponse>();
    expect(body.chat).toEqual({ enabled: true, day: '2026-12-19', questions: 3, limit: 50, calls: 5 });
    // the fields that were there stay as they were
    expect(body.now).toBe(NOW);
    expect(body.jobs).toEqual([{ job: 'prices', region: R, okAt: NOW - 60, count: 12, errAt: null, err: null, expectedIntervalSec: 600 }]);
    expect(body.scores).toMatchObject({ active: 0, pending: 0, skipped: 0, total: 0 });
  });
  it('is zero before the first question of the day and says when the chat is off', async () => {
    const { app } = await setup({ config: { chat: { ...CHAT_DEFAULTS, enabled: false } } });
    expect((await get(app, '/api/status')).json<StatusResponse>().chat).toEqual({ enabled: false, day: '2026-12-19', questions: 0, limit: 2000, calls: 0 });
  });
  it('leaves only the chat out when its usage cannot be read', async () => {
    const { app, table } = await setup();
    await table.putItem(PK_COLLECT, `prices#${R}`, { okAt: NOW - 60, count: 12, errAt: null, err: null });
    vi.spyOn(table, 'getItem').mockRejectedValue(new Error('table down'));
    const res = await get(app, '/api/status');
    expect(res.statusCode).toBe(200);
    const body = res.json<StatusResponse>();
    expect(body.chat).toBeUndefined();
    expect('chat' in body).toBe(false);
    expect(body.jobs).toHaveLength(1);
    expect(body.now).toBe(NOW);
  });
});

describe('session', () => {
  it('refuses every data route without a session', async () => {
    const { app } = await setup({ config: { devAuth: false, cognito: { domain: 'x.auth.ap-northeast-2.amazoncognito.com', clientId: 'c', userPoolId: 'ap-northeast-2_AbCdEfGhI' } } });
    for (const url of [`/api/snapshot/${R}`, '/api/catalog/instances', '/api/catalog/models', `/api/series?kind=price&region=${R}&type=g6e.4xlarge`, '/api/status', '/api/me']) {
      const res = await get(app, url);
      expect(res.statusCode, url).toBe(401);
      expect(res.json()).toEqual({ error: 'unauthorized' });
    }
  });
});

describe('reuse of answers that read the table', () => {
  it('reads the collect status once in 30 seconds', async () => {
    const { app, table, clock } = await setup();
    const reads = vi.spyOn(table, 'queryItems');
    expect((await get(app, '/api/status')).statusCode).toBe(200);
    const after = reads.mock.calls.length;
    expect(after).toBeGreaterThan(0);
    clock.now += 29;
    expect((await get(app, '/api/status')).statusCode).toBe(200);
    expect(reads.mock.calls.length).toBe(after);
    clock.now += 2;
    await get(app, '/api/status');
    expect(reads.mock.calls.length).toBe(after * 2);
  });
  it('hides account numbers and ARNs in the error text of a job', async () => {
    const { app, table } = await setup();
    await table.putItem(PK_COLLECT, `prices#${R}`, {
      okAt: null, count: null, errAt: NOW - 60,
      err: 'User: arn:aws:sts::123456789012:assumed-role/spot-monitor-collector-role/x is not authorized on account 123456789012',
    });
    const body = (await get(app, '/api/status')).json<StatusResponse>();
    expect(body.jobs[0]?.err).toBe('User: <arn> is not authorized on account <account>');
  });
  it('names only the kind of an error on the public site: the sentence can hold addresses and names of the environment', async () => {
    const { app, table } = await setup({ config: { access: 'public', devAuth: false } });
    const errors: Array<[sk: string, err: string, shown: string]> = [
      [`prices#${R}`, 'TimeoutError: connect ETIMEDOUT 10.0.12.34:443', 'TimeoutError'],
      [`scores#${R}`, 'Error: getaddrinfo ENOTFOUND vpce-0abc-xyz.ec2.ap-northeast-2.vpce.amazonaws.com', 'Error'],
      // cut at 300 characters in the middle of an account number
      [`advisor#${R}`, 'AccessDeniedException: User: ARN:AWS:STS::1234567', 'AccessDeniedException'],
      [`catalog#${R}`, '10.0.0.7 refused the connection to table spot-monitor', 'Error'],
    ];
    for (const [sk, err] of errors) await table.putItem(PK_COLLECT, sk, { okAt: null, count: null, errAt: NOW - 60, err });
    const res = await get(app, '/api/status');
    expect(res.statusCode).toBe(200);
    const shown = new Map(res.json<StatusResponse>().jobs.map((job) => [`${job.job}#${job.region}`, job.err]));
    for (const [sk, , name] of errors) expect(shown.get(sk), sk).toBe(name);
    for (const leak of ['10.0.', 'vpce', 'amazonaws', '1234567', 'ARN', 'spot-monitor']) expect(res.payload, leak).not.toContain(leak);
  });
  it('reads a series once in 5 minutes, per question', async () => {
    const { app, table, clock } = await setup();
    const reads = vi.spyOn(table, 'queryDays');
    const url = priceOf('g6e.4xlarge', 7);
    const first = await get(app, url);
    expect(first.statusCode).toBe(200);
    const after = reads.mock.calls.length;
    expect(after).toBeGreaterThan(0);
    clock.now += 299;
    const again = await get(app, url);
    expect(again.json()).toEqual(first.json());
    expect(reads.mock.calls.length).toBe(after);
    clock.now += 2;
    await get(app, url);
    expect(reads.mock.calls.length).toBe(after * 2);
  });
  it('reads the table once for the ranges of one type that a screen asks together', async () => {
    const { app, table, clock } = await setup();
    const day = (n: number): number => DAY19 - n * 86400;
    const [old, mid, last]: SeriesPoint[] = [[day(30) + 60, 0.4], [day(18) + 60, 0.5], [day(1) + 60, 0.7]];
    await table.putDays([
      { pk: priceSeriesPk(R, 'm7g.xlarge', 'ap-northeast-2a'), day: '2026-11-19', points: [old!] },
      { pk: priceSeriesPk(R, 'm7g.xlarge', 'ap-northeast-2a'), day: '2026-12-01', points: [mid!] },
      { pk: priceSeriesPk(R, 'm7g.xlarge', 'ap-northeast-2a'), day: '2026-12-18', points: [last!] },
    ]);
    const reads = vi.spyOn(table, 'queryDays');
    const [quarter, week] = await Promise.all([get(app, priceOf('m7g.xlarge', 90)), get(app, priceOf('m7g.xlarge', 7))]);
    expect(reads.mock.calls.length).toBe(1);
    // each range is cut from the same read: 7 days start with the last price before them
    expect(quarter.json<SeriesResponse>()).toMatchObject({ days: 90, series: [{ points: [old, mid, last] }] });
    expect(week.json<SeriesResponse>()).toMatchObject({ days: 7, series: [{ points: [mid, last] }] });
    clock.now += 5;
    // 30 days start half a day after the oldest price, which is therefore the price they start with
    expect((await get(app, priceOf('m7g.xlarge', 30))).json<SeriesResponse>()).toMatchObject({ days: 30, series: [{ points: [old, mid, last] }] });
    expect(reads.mock.calls.length).toBe(1);
    // the read is not kept for long: half a minute later another range reads again
    clock.now += 30;
    await get(app, priceOf('m7g.xlarge', 14));
    expect(reads.mock.calls.length).toBe(2);
  });
  it('answers a type the catalog does not have with an empty list: no read, and nothing of the budget', async () => {
    const { app, table } = await setup();
    const reads = vi.spyOn(table, 'queryDays');
    for (let i = 1; i <= 40; i++) {
      const res = await get(app, priceOf(`zz${i}.none`), from('198.51.100.7'));
      expect(res.statusCode, `request ${i}`).toBe(200);
      expect(res.json<SeriesResponse>().series).toEqual([]);
    }
    expect((await get(app, `/api/series?kind=score&region=${R}&config=f:zz9`, from('198.51.100.7'))).json<SeriesResponse>().series).toEqual([]);
    expect(reads.mock.calls.length).toBe(0);
    // the budget of the minute is still whole for a type that exists
    expect((await get(app, priceOf('g6e.4xlarge'), from('198.51.100.8'))).statusCode).toBe(200);
    expect(reads.mock.calls.length).toBeGreaterThan(0);
  });
  it('gives one address half of the reads of a minute: its 16th is refused and another address is still answered', async () => {
    const { app, clock } = await setup({ use: wide(40) });
    clock.now = Math.floor(clock.now / 60) * 60 + 10;
    for (let i = 1; i <= 15; i++) expect((await get(app, priceOf(`m7g.s${i}`), from('198.51.100.7'))).statusCode, `read ${i}`).toBe(200);
    const refused = await get(app, priceOf('m7g.s16'), from('198.51.100.7'));
    expect(refused.statusCode).toBe(429);
    expect(refused.json()).toEqual({ error: 'rate-limited' });
    expect(refused.headers['retry-after']).toBe('50');
    expect(refused.headers['cache-control']).toBe('no-store');
    // an answer that is kept costs nothing, also for the address that is over its share
    expect((await get(app, priceOf('m7g.s3'), from('198.51.100.7'))).statusCode).toBe(200);
    expect((await get(app, priceOf('m7g.s16'), from('198.51.100.8'))).statusCode).toBe(200);
  });
  it('writes one log line a minute for the series reads it refuses', async () => {
    const lines: Array<{ msg: string }> = [];
    const { app, clock } = await setup({ use: wide(40), config: { logLevel: 'warn' }, log: (line) => void lines.push(JSON.parse(line)) });
    clock.now = Math.floor(clock.now / 60) * 60 + 10;
    for (let i = 1; i <= 20; i++) await get(app, priceOf(`m7g.s${i}`), from('198.51.100.7'));
    expect(lines.filter((line) => line.msg === 'series reads of the minute are used up').length).toBe(1);
    clock.now += 60;
    for (let i = 21; i <= 40; i++) await get(app, priceOf(`m7g.s${i}`), from('198.51.100.7'));
    expect(lines.filter((line) => line.msg === 'series reads of the minute are used up').length).toBe(2);
  });
  it('refuses the 31st series read of a minute with 429 whoever asks, and answers a stored one', async () => {
    const { app, clock } = await setup({ use: wide(40) });
    clock.now = Math.floor(clock.now / 60) * 60 + 10;
    for (let i = 1; i <= 30; i++) {
      expect((await get(app, priceOf(`m7g.s${i}`), from(i <= 15 ? '198.51.100.7' : '198.51.100.8'))).statusCode, `read ${i}`).toBe(200);
    }
    const refused = await get(app, priceOf('m7g.s31'), from('198.51.100.9'));
    expect(refused.statusCode).toBe(429);
    expect(refused.json()).toEqual({ error: 'rate-limited' });
    expect(refused.headers['retry-after']).toBe('50');
    expect((await get(app, priceOf('m7g.s5'), from('198.51.100.9'))).statusCode).toBe(200);
    clock.now += 50;
    expect((await get(app, priceOf('m7g.s31'), from('198.51.100.9'))).statusCode).toBe(200);
  });
  it('does not keep a question that was refused as a bad request', async () => {
    const { app, table } = await setup();
    const reads = vi.spyOn(table, 'queryDays');
    expect((await get(app, `/api/series?kind=price&region=${R}&type=BAD`)).statusCode).toBe(400);
    expect(reads.mock.calls.length).toBe(0);
  });
});
