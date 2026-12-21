import { gzipSync } from 'node:zlib';
import { REGIONS } from '@spot-monitor/shared';
import type { AccuracyFile, InstanceCatalog, ModelCatalog, RegionForecast, RegionSnapshot } from '@spot-monitor/shared';
import { FORECAST_ACCURACY_KEY, INSTANCE_CATALOG_KEY, MODEL_CATALOG_KEY, MemoryObjectStore, forecastLatestKey, snapshotKey, writeJsonGz } from '@spot-monitor/store';
import type { ObjectResult, ObjectStore } from '@spot-monitor/store';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ObjectCache, cacheKeys } from './objectCache.js';

const KEY = 'snapshots/ap-northeast-2.json.gz';
const catalog: InstanceCatalog = { builtAt: 5, specs: {}, regions: {} };

function setup() {
  const inner = new MemoryObjectStore();
  const calls: Array<{ key: string; ifNoneMatch: string | undefined; status: ObjectResult['status'] | 'error' }> = [];
  const failing = new Set<string>();
  const store: ObjectStore = {
    async get(key, opts) {
      if (failing.has(key)) {
        calls.push({ key, ifNoneMatch: opts?.ifNoneMatch, status: 'error' });
        throw new Error('store is down');
      }
      const res = await inner.get(key, opts);
      calls.push({ key, ifNoneMatch: opts?.ifNoneMatch, status: res.status });
      return res;
    },
    put: (key, body, meta) => inner.put(key, body, meta),
  };
  const clock = { now: 1000 };
  const errors: string[] = [];
  const cache = new ObjectCache(store, [KEY, INSTANCE_CATALOG_KEY], () => clock.now, (key) => void errors.push(key));
  return { inner, store, calls, failing, clock, cache, errors };
}

afterEach(() => vi.useRealTimers());

describe('ObjectCache', () => {
  it('has nothing for a key that the store does not have', async () => {
    const { cache } = setup();
    await cache.refresh();
    expect(cache.get(KEY)).toBeNull();
    expect(cache.lastOkAt(KEY)).toBeNull();
    expect(cache.catalog()).toBeNull();
  });
  it('loads the body, the ETag and the metadata of each key', async () => {
    const { inner, cache } = setup();
    const { etag } = await writeJsonGz(inner, KEY, { a: 1 }, { 'built-at': '900' });
    await cache.refresh();
    const got = cache.get(KEY)!;
    expect(got).toMatchObject({ etag, metadata: { 'built-at': '900' }, fetchedAt: 1000 });
    expect(got.body.equals((await inner.get(KEY) as { body: Buffer }).body)).toBe(true);
    expect(cache.lastOkAt(KEY)).toBe(1000);
  });
  it('asks with the ETag it has and keeps the body of an unchanged object', async () => {
    const { inner, cache, calls, clock } = setup();
    const { etag } = await writeJsonGz(inner, KEY, { a: 1 });
    await cache.refresh();
    clock.now = 1060;
    await cache.refresh();
    const second = calls.filter((c) => c.key === KEY)[1]!;
    expect(second).toEqual({ key: KEY, ifNoneMatch: etag, status: 'not-modified' });
    expect(cache.get(KEY)!.fetchedAt).toBe(1000);
    expect(cache.lastOkAt(KEY)).toBe(1060);
  });
  it('replaces the body when the object changed', async () => {
    const { inner, cache, clock } = setup();
    await writeJsonGz(inner, KEY, { a: 1 });
    await cache.refresh();
    const { etag } = await writeJsonGz(inner, KEY, { a: 2 });
    clock.now = 1060;
    await cache.refresh();
    expect(cache.get(KEY)).toMatchObject({ etag, fetchedAt: 1060 });
  });
  it('keeps what it has and does not throw when the store fails', async () => {
    const { inner, cache, failing, clock, errors } = setup();
    const { etag } = await writeJsonGz(inner, KEY, { a: 1 });
    await cache.refresh();
    failing.add(KEY);
    clock.now = 1060;
    await expect(cache.refresh()).resolves.toBeUndefined();
    expect(cache.get(KEY)).toMatchObject({ etag, fetchedAt: 1000 });
    expect(cache.lastOkAt(KEY)).toBe(1000);
    expect(errors).toEqual([KEY]);
  });
  it('loads the other keys when one key fails', async () => {
    const { inner, cache, failing } = setup();
    await writeJsonGz(inner, KEY, { a: 1 });
    await writeJsonGz(inner, INSTANCE_CATALOG_KEY, catalog);
    failing.add(KEY);
    await cache.refresh();
    expect(cache.get(KEY)).toBeNull();
    expect(cache.catalog()).toEqual(catalog);
  });
  it('parses the catalog once per version', async () => {
    const { inner, cache } = setup();
    await writeJsonGz(inner, INSTANCE_CATALOG_KEY, catalog);
    await cache.refresh();
    const first = cache.catalog();
    expect(first).toEqual(catalog);
    expect(cache.catalog()).toBe(first);
    await writeJsonGz(inner, INSTANCE_CATALOG_KEY, { ...catalog, builtAt: 6 });
    await cache.refresh();
    expect(cache.catalog()!.builtAt).toBe(6);
  });
  it('refreshes on its interval until it is stopped', async () => {
    vi.useFakeTimers();
    const { cache, calls } = setup();
    cache.start(1000);
    await vi.advanceTimersByTimeAsync(2500);
    expect(calls.filter((c) => c.key === KEY).length).toBe(2);
    cache.stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(calls.filter((c) => c.key === KEY).length).toBe(2);
  });
  it('does not start a second refresh while one is running', async () => {
    const { inner } = setup();
    let release: () => void = () => {};
    let gets = 0;
    const slow: ObjectStore = {
      async get(key, opts) {
        gets++;
        await new Promise<void>((resolve) => (release = resolve));
        return inner.get(key, opts);
      },
      put: (key, body, meta) => inner.put(key, body, meta),
    };
    const cache = new ObjectCache(slow, [KEY], () => 1);
    const first = cache.refresh();
    const second = cache.refresh();
    release();
    await Promise.all([first, second]);
    expect(gets).toBe(1);
  });
});

describe('the forecast objects in the cache', () => {
  const R = 'ap-northeast-2';
  const forecast = (generatedAt: number): RegionForecast => ({ region: R, generatedAt, model: 'chronos-3-base@test', prices: {}, scores: {}, skipped: {} });
  const accuracy: AccuracyFile = { builtAt: 7, price: { own: {}, gpu: {}, general: {} }, score: { own: {}, all: {} }, advice: {} };
  const snapshot: RegionSnapshot = { region: R, builtAt: 9, pricesAt: 9, scoresAt: null, advisorAt: null, catalogAt: 9, scoreConfigs: {}, types: [] };
  function setupAll() {
    const store = new MemoryObjectStore();
    const errors: string[] = [];
    return { store, errors, cache: new ObjectCache(store, cacheKeys(), () => 1000, (key) => void errors.push(key)) };
  }

  it('lists the forecast object of every Region and the error sums among the keys it keeps', () => {
    for (const r of REGIONS) expect(cacheKeys()).toContain(forecastLatestKey(r.code));
    expect(cacheKeys()).toContain(FORECAST_ACCURACY_KEY);
  });
  it('has no forecast, error sums or snapshot before the store has them', async () => {
    const { cache } = setupAll();
    await cache.refresh();
    expect([cache.forecast(R), cache.accuracy(), cache.snapshot(R), cache.forecast('zz')]).toEqual([null, null, null, null]);
  });
  it('parses the forecast of a Region, the error sums and a snapshot once per version', async () => {
    const { cache, store } = setupAll();
    await writeJsonGz(store, forecastLatestKey(R), forecast(5));
    await writeJsonGz(store, FORECAST_ACCURACY_KEY, accuracy);
    await writeJsonGz(store, snapshotKey(R), snapshot);
    await cache.refresh();
    const first = cache.forecast(R);
    expect(first).toEqual(forecast(5));
    expect(cache.forecast(R)).toBe(first);
    expect(cache.accuracy()).toEqual(accuracy);
    expect(cache.accuracy()).toBe(cache.accuracy());
    expect(cache.snapshot(R)).toEqual(snapshot);
    expect(cache.snapshot(R)).toBe(cache.snapshot(R));
    expect(cache.forecast('us-east-1')).toBeNull();
    await writeJsonGz(store, forecastLatestKey(R), forecast(6));
    await cache.refresh();
    expect(cache.forecast(R)).toEqual(forecast(6));
  });
  it('keeps the last version it could read when a newer one is not JSON, and reports the key', async () => {
    const { cache, store, errors } = setupAll();
    await writeJsonGz(store, forecastLatestKey(R), forecast(5));
    await cache.refresh();
    expect(cache.forecast(R)?.generatedAt).toBe(5);
    await store.put(forecastLatestKey(R), Buffer.from('not gzip'), { contentType: 'application/json' });
    await cache.refresh();
    expect(cache.forecast(R)?.generatedAt).toBe(5);
    expect(errors).toContain(forecastLatestKey(R));
  });
});

describe('ObjectCache parsed snapshots and models', () => {
  const REGION = 'ap-northeast-2';
  const snapshot = (builtAt: number): RegionSnapshot => ({ region: REGION, builtAt, pricesAt: builtAt, scoresAt: null, advisorAt: null, catalogAt: builtAt, scoreConfigs: {}, types: [] });
  const models = (builtAt: number): ModelCatalog => ({ builtAt, models: [], skipped: [] });
  const META = { contentType: 'application/json', contentEncoding: 'gzip' as const };
  function parsed() {
    const inner = new MemoryObjectStore();
    const errors: string[] = [];
    const cache = new ObjectCache(inner, [KEY, INSTANCE_CATALOG_KEY, MODEL_CATALOG_KEY], () => 1000, (key) => void errors.push(key));
    return { inner, cache, errors };
  }

  it('has no snapshot and no models before the store has them', async () => {
    const { cache } = parsed();
    await cache.refresh();
    expect(cache.snapshot(REGION)).toBeNull();
    expect(cache.snapshot('us-east-1')).toBeNull();
    expect(cache.models()).toBeNull();
  });
  it('parses the snapshot of a region once per version', async () => {
    const { inner, cache } = parsed();
    await writeJsonGz(inner, KEY, snapshot(900));
    await cache.refresh();
    const first = cache.snapshot(REGION);
    expect(first).toEqual(snapshot(900));
    expect(cache.snapshot(REGION)).toBe(first);
    await cache.refresh();
    expect(cache.snapshot(REGION)).toBe(first);

    await writeJsonGz(inner, KEY, snapshot(960));
    await cache.refresh();
    const second = cache.snapshot(REGION);
    expect(second).toEqual(snapshot(960));
    expect(second).not.toBe(first);
    expect(cache.snapshot(REGION)).toBe(second);
  });
  it('is null for a snapshot that is not JSON or not a snapshot when it never had a valid one, without throwing, and reports it once', async () => {
    const { inner, cache, errors } = parsed();
    await inner.put(KEY, gzipSync(Buffer.from('{"region":')), META);
    await cache.refresh();
    expect(cache.snapshot(REGION)).toBeNull();
    expect(cache.snapshot(REGION)).toBeNull();
    expect(errors).toEqual([KEY]);

    await inner.put(KEY, Buffer.from('not gzip'), META);
    await cache.refresh();
    expect(cache.snapshot(REGION)).toBeNull();

    await writeJsonGz(inner, KEY, { region: REGION, builtAt: 5 });
    await cache.refresh();
    expect(cache.snapshot(REGION)).toBeNull();

    await writeJsonGz(inner, KEY, snapshot(990));
    await cache.refresh();
    expect(cache.snapshot(REGION)).toEqual(snapshot(990));
  });
  it('keeps the last valid snapshot when a newer version cannot be unpacked, parsed or is not a snapshot, and reports each such version once', async () => {
    const { inner, cache, errors } = parsed();
    await writeJsonGz(inner, KEY, snapshot(900));
    await cache.refresh();
    const valid = cache.snapshot(REGION);
    expect(valid).toEqual(snapshot(900));

    await inner.put(KEY, gzipSync(Buffer.from('{"region":')), META);
    await cache.refresh();
    expect(cache.snapshot(REGION)).toBe(valid);
    expect(cache.snapshot(REGION)).toBe(valid);
    expect(errors).toEqual([KEY]);

    await inner.put(KEY, Buffer.from('not gzip'), META);
    await cache.refresh();
    expect(cache.snapshot(REGION)).toBe(valid);

    await writeJsonGz(inner, KEY, { region: REGION, builtAt: 5 });
    await cache.refresh();
    expect(cache.snapshot(REGION)).toBe(valid);
    expect(cache.snapshot(REGION)).toBe(valid);
    expect(errors).toEqual([KEY, KEY, KEY]);

    await writeJsonGz(inner, KEY, snapshot(990));
    await cache.refresh();
    expect(cache.snapshot(REGION)).toEqual(snapshot(990));
    expect(errors).toEqual([KEY, KEY, KEY]);
  });
  it('parses the model catalog once per version', async () => {
    const { inner, cache } = parsed();
    await writeJsonGz(inner, MODEL_CATALOG_KEY, models(800));
    await cache.refresh();
    const first = cache.models();
    expect(first).toEqual(models(800));
    expect(cache.models()).toBe(first);
    await writeJsonGz(inner, MODEL_CATALOG_KEY, models(860));
    await cache.refresh();
    expect(cache.models()).toEqual(models(860));
    expect(cache.models()).not.toBe(first);
  });
  it('is null for a model catalog that is not JSON or does not have the shape of one, without throwing', async () => {
    const { inner, cache, errors } = parsed();
    await inner.put(MODEL_CATALOG_KEY, gzipSync(Buffer.from('[')), META);
    await cache.refresh();
    expect(cache.models()).toBeNull();
    expect(cache.models()).toBeNull();
    expect(errors).toEqual([MODEL_CATALOG_KEY]);
    await writeJsonGz(inner, MODEL_CATALOG_KEY, { builtAt: 1, models: [{ id: 'x' }], skipped: [] });
    await cache.refresh();
    expect(cache.models()).toBeNull();
    await writeJsonGz(inner, MODEL_CATALOG_KEY, models(900));
    await cache.refresh();
    expect(cache.models()).toEqual(models(900));
  });
});
