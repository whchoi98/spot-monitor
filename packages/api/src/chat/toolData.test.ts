import type { InstanceCatalog, InstanceSpec, ModelCatalog, RegionSnapshot, SeriesResponse } from '@spot-monitor/shared';
import { INSTANCE_CATALOG_KEY, MODEL_CATALOG_KEY, MemoryObjectStore, MemoryTableStore, priceSeriesPk, snapshotKey, writeJsonGz } from '@spot-monitor/store';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { CHAT_DEFAULTS, type Config } from '../config.js';
import { ObjectCache, cacheKeys } from '../data/objectCache.js';
import { toolData } from './toolData.js';

const R = 'ap-northeast-2';
const NOW = 1_797_811_500;
const VISITOR = '198.51.100.7';

const spec = (type: string, gpu = false): InstanceSpec => {
  const [family = '', size = ''] = type.split('.');
  return { type, family, size, vcpu: 4, memMiB: 16_384, arch: ['x86_64'], gpu: gpu ? { name: 'L40S', maker: 'NVIDIA', count: 1, memMiBEach: 46_068, memMiBTotal: 46_068 } : null };
};
/** m7g.s1 to m7g.s<n>, each offered in one AZ, and one GPU type. */
function catalogOf(n: number): InstanceCatalog {
  const names = Array.from({ length: n }, (_, i) => `m7g.s${i + 1}`);
  return {
    builtAt: NOW - 3600,
    specs: { 'g6e.xlarge': spec('g6e.xlarge', true), ...Object.fromEntries(names.map((name) => [name, spec(name)])) },
    regions: { [R]: { azs: { 'apne2-az1': 'ap-northeast-2a' }, offerings: { 'g6e.xlarge': ['apne2-az1'], ...Object.fromEntries(names.map((name) => [name, ['apne2-az1']])) }, onDemand: {} } },
  };
}
const snapshot: RegionSnapshot = { region: R, builtAt: NOW - 120, pricesAt: NOW - 120, scoresAt: null, advisorAt: null, catalogAt: NOW - 3600, scoreConfigs: {}, types: [] };
const models: ModelCatalog = { builtAt: NOW - 900, models: [], skipped: [] };
const config: Config = {
  port: 8080, region: R, tableName: null, bucketName: null, dataDir: null, cognito: null, cookieKeySecretId: null,
  publicBaseUrl: 'http://localhost:8080', staticDir: '/nonexistent', devAuth: false, access: 'public', apiRequestsPerMinute: 240, logLevel: 'info', forecast: { perDay: 300, perVisitorHour: 10, perAddressDay: 20, cacheSec: 43_200, effort: 'low' }, chat: CHAT_DEFAULTS,
};

async function cacheWith(catalog: InstanceCatalog | null = catalogOf(2)) {
  const objects = new MemoryObjectStore();
  if (catalog) await writeJsonGz(objects, INSTANCE_CATALOG_KEY, catalog);
  await writeJsonGz(objects, snapshotKey(R), snapshot);
  await writeJsonGz(objects, MODEL_CATALOG_KEY, models);
  const cache = new ObjectCache(objects, cacheKeys(), () => NOW);
  await cache.refresh();
  return { objects, cache };
}
const answer: SeriesResponse = { kind: 'price', region: R, type: 'm7g.s1', days: 7, series: [{ az: 'ap-northeast-2a', azId: 'apne2-az1', points: [[NOW - 3600, 0.1]] }] };

describe('toolData', () => {
  it('reads the catalog, the snapshots and the model catalog from the cache', async () => {
    const { cache } = await cacheWith();
    const data = toolData({ cache, inject: async () => ({ statusCode: 500, body: '' }), now: () => NOW });
    expect(data.catalog()?.builtAt).toBe(NOW - 3600);
    expect(data.snapshot(R)).toEqual(snapshot);
    expect(data.snapshot('us-east-1')).toBeNull();
    expect(data.models()).toEqual(models);
    expect(data.now()).toBe(NOW);
    expect(data.forecast).toBeUndefined();
  });
  it('hands on the forecast lookup it is given', async () => {
    const { cache } = await cacheWith();
    const forecast = async () => null;
    expect(toolData({ cache, inject: async () => ({ statusCode: 500, body: '' }), forecast, now: () => NOW }).forecast).toBe(forecast);
  });
  it('asks GET /api/series with the names that route has, as the visitor', async () => {
    const { cache } = await cacheWith();
    const calls: Array<{ url: string; headers: Record<string, string> }> = [];
    const data = toolData({
      cache,
      inject: async (url, headers) => {
        calls.push({ url, headers });
        return { statusCode: 200, body: JSON.stringify(answer) };
      },
      now: () => NOW,
    });
    expect(await data.series({ type: 'm7g.s1', region: R, metric: 'price', days: 7 }, VISITOR)).toEqual(answer);
    await data.series({ type: 'm7g.s1', region: R, metric: 'score', days: 30 }, VISITOR);
    await data.series({ type: 'g6e.xlarge', region: R, metric: 'score', days: 90 }, VISITOR);
    expect(calls.map((c) => c.url)).toEqual([
      `/api/series?kind=price&region=${R}&type=m7g.s1&days=7`,
      `/api/series?kind=score&region=${R}&config=f%3Am7g&days=30`,
      `/api/series?kind=score&region=${R}&config=t%3Ag6e.xlarge&days=90`,
    ]);
    // the series route reads the viewer as the second address from the right
    expect(calls[0]?.headers).toEqual({ 'x-forwarded-for': `${VISITOR}, 127.0.0.1` });
  });
  it('reads 429 as rate-limited, 404 as not-found and every other failure as unavailable', async () => {
    const { cache } = await cacheWith();
    const ask = async (statusCode: number, body = '{"error":"x"}') =>
      toolData({ cache, inject: async () => ({ statusCode, body }), now: () => NOW }).series({ type: 'm7g.s1', region: R, metric: 'price', days: 7 }, VISITOR);
    expect(await ask(429)).toEqual({ error: 'rate-limited' });
    expect(await ask(404)).toEqual({ error: 'not-found' });
    expect(await ask(400)).toEqual({ error: 'unavailable' });
    expect(await ask(503)).toEqual({ error: 'unavailable' });
    expect(await ask(200, 'not json')).toEqual({ error: 'unavailable' });
    expect(await ask(200, '{"kind":"price"}')).toEqual({ error: 'unavailable' });
    const failing = toolData({ cache, inject: async () => Promise.reject(new Error('down')), now: () => NOW });
    expect(await failing.series({ type: 'm7g.s1', region: R, metric: 'price', days: 7 }, VISITOR)).toEqual({ error: 'unavailable' });
  });
  it('asks nothing for a type the catalog does not have, or without a catalog', async () => {
    let asked = 0;
    const inject = async () => {
      asked += 1;
      return { statusCode: 200, body: JSON.stringify(answer) };
    };
    const withCatalog = toolData({ cache: (await cacheWith()).cache, inject, now: () => NOW });
    expect(await withCatalog.series({ type: 'zz9.large', region: R, metric: 'score', days: 7 }, VISITOR)).toEqual({ error: 'not-found' });
    const without = toolData({ cache: (await cacheWith(null)).cache, inject, now: () => NOW });
    expect(await without.series({ type: 'm7g.s1', region: R, metric: 'price', days: 7 }, VISITOR)).toEqual({ error: 'unavailable' });
    expect(asked).toBe(0);
  });
  it('counts a read against the address of the visitor, as the series route does for a browser', async () => {
    const { objects, cache } = await cacheWith(catalogOf(20));
    const table = new MemoryTableStore();
    await table.putDays([{ pk: priceSeriesPk(R, 'm7g.s1', 'ap-northeast-2a'), day: '2026-12-20', points: [[NOW - 7200, 0.1]] }]);
    const app = await buildApp({ config, objects, table, cookieKey: Buffer.alloc(32, 1), now: () => NOW, cache });
    const data = toolData({ cache, inject: async (url, headers) => app.inject({ method: 'GET', url, headers }), now: () => NOW });
    const read = (type: string, address: string) => data.series({ type, region: R, metric: 'price', days: 7 }, address);

    const first = await read('m7g.s1', VISITOR);
    expect(first).toMatchObject({ kind: 'price', type: 'm7g.s1', series: [{ az: 'ap-northeast-2a', points: [[NOW - 7200, 0.1]] }] });
    // 15 reads a minute for one address: the 16th type is refused for this visitor and not for another
    for (let i = 2; i <= 15; i++) expect(await read(`m7g.s${i}`, VISITOR), `read ${i}`).not.toHaveProperty('error');
    expect(await read('m7g.s16', VISITOR)).toEqual({ error: 'rate-limited' });
    expect(await read('m7g.s16', '203.0.113.9')).not.toHaveProperty('error');
    await app.close();
  });
});
