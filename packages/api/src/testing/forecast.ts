import { PATH_STEPS, configKey, pairKey, priceSeriesId, scoreSeriesId } from '@spot-monitor/shared';
import type { AccuracyFile, EvalCell, InstanceCatalog, InstanceSpec, RegionForecast, StoredSeries } from '@spot-monitor/shared';
import { FORECAST_ACCURACY_KEY, INSTANCE_CATALOG_KEY, MemoryObjectStore, MemoryTableStore, forecastLatestKey, writeJsonGz } from '@spot-monitor/store';
import { CHAT_DEFAULTS } from '../config.js';
import type { Config } from '../config.js';
import { ObjectCache, cacheKeys } from '../data/objectCache.js';

// What the forecast tests of the API share: a catalog, the forecast object of one Region and the error sums.

export const R = 'ap-northeast-2';
/** the forecast time: 2026-12-19T12:00:00Z */
export const G = 1_797_681_600;
export const NOW = G + 1500;
export const TODAY = '2026-12-19';
/** two AZs with a forecast, a score forecast of its own configuration */
export const GPU = 'g6e.4xlarge';
/** values carried over from the run an hour before, one AZ left out, the score of its family left out */
export const GENERAL = 'm7g.large';
/** a price forecast, and a family whose score nobody collects */
export const NO_SCORE = 'r7g.large';
/** offered in the Region, with neither a price nor a score forecast */
export const NOTHING = 'm7g.xlarge';
/** in the catalog, and not offered in the Region */
export const ELSEWHERE = 'c7g.large';

export const stored = (last: number, over: Partial<StoredSeries> = {}): StoredSeries => ({
  last, avg7: last, days: 30, q: PATH_STEPS.map((_, i) => [last * 0.9, last * (1 + i / 100), last * 1.2]), ...over,
});

export const regionForecast = (over: Partial<RegionForecast> = {}): RegionForecast => ({
  region: R,
  generatedAt: G,
  model: 'chronos-3-base@test',
  prices: {
    [GPU]: { 'ap-northeast-2c': stored(1), 'ap-northeast-2a': stored(1.2) },
    [GENERAL]: { 'ap-northeast-2a': stored(0.03, { at: G - 3600 }), 'ap-northeast-2b': stored(0.04, { at: G - 3600 }) },
    [NO_SCORE]: { 'ap-northeast-2a': stored(0.05) },
  },
  scores: { [`t:${GPU}`]: { last: 7, avg7: 6.5, days: 20, q: PATH_STEPS.map(() => [6.4, 7.5, 8.6]) } },
  skipped: { [priceSeriesId(R, GENERAL, 'ap-northeast-2c')]: 'short', [scoreSeriesId(R, 'f:m7g')]: 'short' },
  ...over,
});

const spec = (type: string, gpu: boolean): InstanceSpec => {
  const [family = '', size = ''] = type.split('.');
  return { type, family, size, vcpu: 4, memMiB: 16384, arch: ['x86_64'], gpu: gpu ? { name: 'L40S', maker: 'NVIDIA', count: 1, memMiBEach: 45776, memMiBTotal: 45776 } : null };
};

export const catalog: InstanceCatalog = {
  builtAt: NOW - 3600,
  specs: Object.fromEntries([GPU, GENERAL, NO_SCORE, NOTHING, ELSEWHERE].map((type) => [type, spec(type, type === GPU)])),
  regions: {
    [R]: {
      azs: { 'apne2-az1': 'ap-northeast-2a', 'apne2-az2': 'ap-northeast-2b', 'apne2-az3': 'ap-northeast-2c' },
      offerings: { [GPU]: ['apne2-az1', 'apne2-az3'], [GENERAL]: ['apne2-az1', 'apne2-az2', 'apne2-az3'], [NO_SCORE]: ['apne2-az1'], [NOTHING]: ['apne2-az1'] },
      onDemand: { [GPU]: 3, [GENERAL]: 0.1 },
    },
    'us-east-1': { azs: { 'use1-az1': 'us-east-1a' }, offerings: { [GPU]: ['use1-az1'] }, onDemand: {} },
  },
};

export const cell = (n: number): EvalCell => ({ n, ape: n * 4, apePrev: n * 5, apeAvg7: n * 6, hits: n * 0.75, bt: 0 });

export const accuracyFile: AccuracyFile = {
  builtAt: G,
  price: { own: { [pairKey(R, GPU)]: { '24h': cell(20), '7d': cell(19) } }, gpu: { '24h': cell(900), '7d': cell(800) }, general: { '24h': cell(5000) } },
  score: { own: { [configKey(R, `t:${GPU}`)]: { '24h': cell(3) } }, all: { '24h': cell(100) } },
  advice: {},
};

export const config = (over: Partial<Config> = {}): Config => ({
  port: 8080, region: R, tableName: null, bucketName: null, dataDir: null, cognito: null, cookieKeySecretId: null,
  publicBaseUrl: 'http://localhost:8080', staticDir: '/nonexistent', devAuth: false, access: 'public', apiRequestsPerMinute: 240, logLevel: 'info',
  forecast: { perDay: 300, perVisitorHour: 10, perAddressDay: 20, cacheSec: 43_200, effort: 'low' }, chat: CHAT_DEFAULTS, ...over,
});

/** The stores of a test with the catalog in them; the forecast object and the error sums unless null is given. */
export async function forecastStores(o: { forecast?: RegionForecast | null; accuracy?: AccuracyFile | null } = {}) {
  const objects = new MemoryObjectStore();
  const table = new MemoryTableStore();
  const clock = { now: NOW };
  await writeJsonGz(objects, INSTANCE_CATALOG_KEY, catalog, { 'built-at': String(catalog.builtAt) });
  if (o.forecast !== null) await writeJsonGz(objects, forecastLatestKey(R), o.forecast ?? regionForecast(), { 'built-at': String(G) });
  if (o.accuracy !== null) await writeJsonGz(objects, FORECAST_ACCURACY_KEY, o.accuracy ?? accuracyFile, { 'built-at': String(G) });
  const cache = new ObjectCache(objects, cacheKeys(), () => clock.now);
  await cache.refresh();
  return { objects, table, clock, cache };
}
