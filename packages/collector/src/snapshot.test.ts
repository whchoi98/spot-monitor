import { REGION_SCORE_KEY } from '@spot-monitor/shared';
import type { InstanceCatalog, InstanceSpec, RegionSnapshot, ScoreConfigInfo } from '@spot-monitor/shared';
import {
  ADVISOR_LAYER_KEY, INSTANCE_CATALOG_KEY, PK_COLLECT, PK_SCORE_CONFIG, SK_ROLLOUT, pricesLayerKey, readJsonGz, scoresLayerKey, snapshotKey, writeJsonGz,
} from '@spot-monitor/store';
import { describe, expect, it } from 'vitest';
import { runAdvisor } from './jobs/advisor.js';
import { runBackfill } from './jobs/backfill.js';
import { runCatalog } from './jobs/catalog.js';
import { runPrices } from './jobs/prices.js';
import { runScores } from './jobs/scores.js';
import type { AdvisorLayer, PricesLayer, ScoresLayer } from './layers.js';
import { runOnce, runPerRegion } from './runJob.js';
import type { CollectStatus } from './runJob.js';
import { DEFAULT_SCORE_OPTS } from './scoreConfigs.js';
import type { ScoreConfigState } from './scoreConfigs.js';
import { buildSnapshot, writeSnapshot } from './snapshot.js';
import type { SnapshotInput } from './snapshot.js';
import { FIXTURE_REGIONS, fakeDeps, fixture } from './testing/fakes.js';
import type { FakeDeps } from './testing/fakes.js';

const R = 'ap-northeast-2';
const NOW = 1797700000;
const spec = (type: string, gpuMem: number | null): InstanceSpec => {
  const [family = '', size = ''] = type.split('.');
  return {
    type, family, size, vcpu: 2, memMiB: 8192, arch: ['arm64'],
    gpu: gpuMem === null ? null : { name: 'L40S', maker: 'NVIDIA', count: 1, memMiBEach: gpuMem, memMiBTotal: gpuMem },
  };
};
const catalog: InstanceCatalog = {
  builtAt: 100,
  specs: { 'm7g.large': spec('m7g.large', null), 'c6g.large': spec('c6g.large', null), 'g6e.xlarge': spec('g6e.xlarge', 45776) },
  regions: {
    [R]: {
      azs: { 'apne2-az1': 'ap-northeast-2a', 'apne2-az2': 'ap-northeast-2b', 'apne2-az3': 'ap-northeast-2c' },
      offerings: { 'm7g.large': ['apne2-az1', 'apne2-az2'], 'g6e.xlarge': ['apne2-az3', 'apne2-az1'], 'c6g.large': ['apne2-az2'] },
      onDemand: { 'm7g.large': 0.1, 'g6e.xlarge': 2 },
    },
    'us-east-1': { azs: { 'use1-az1': 'us-east-1a' }, offerings: { 'm7g.large': ['use1-az1'] }, onDemand: {} },
  },
};
const prices: PricesLayer = {
  region: R, updatedAt: 200,
  latest: {
    'm7g.large': { 'ap-northeast-2a': [150, 0.03] },
    'g6e.xlarge': { 'ap-northeast-2a': [160, 0.7], 'ap-northeast-2c': [161, 0.8], 'ap-northeast-2z': [1, 1] },
    'zz9.large': { 'ap-northeast-2a': [150, 9] },
  },
};
const scores: ScoresLayer = {
  region: R, updatedAt: 300,
  // the AZ entry is what the first scheme wrote: the snapshot does not read it
  latest: { 't:g6e.xlarge': { [REGION_SCORE_KEY]: [290, 9], 'apne2-az3': [291, 3] }, 'f:m7g': { [REGION_SCORE_KEY]: [292, 8] }, 'f:c6g': { [REGION_SCORE_KEY]: [250, 7] } },
};
const advisor: AdvisorLayer = { fetchedAt: 400, regions: { [R]: { 'm7g.large': { r: 1, s: 70 } } } };
const configs: Record<string, ScoreConfigInfo> = {
  't:g6e.xlarge': { kind: 'type', types: ['g6e.xlarge'], state: 'active', reason: null },
  'f:m7g': { kind: 'family', types: ['m7g.large', 'm7g.medium', 'm7g.xlarge'], state: 'active', reason: null },
  'f:c6g': { kind: 'family', types: ['c6g.large'], state: 'skipped', reason: 'fewer-than-3-sizes' },
};
const full: SnapshotInput = { catalog, prices, scores, advisor, configs };
const typeOf = (snap: RegionSnapshot, type: string) => {
  const found = snap.types.find((t) => t.type === type);
  if (!found) throw new Error(`no ${type} in the snapshot`);
  return found;
};

describe('buildSnapshot', () => {
  describe('price change fields', () => {
    const T = 1_000_000_000;
    const D = 86400;
    const withWindow: PricesLayer = {
      region: R, updatedAt: T,
      latest: { 'm7g.large': { 'ap-northeast-2a': [T - 3600, 3], 'ap-northeast-2b': [T - 7200, 5] } },
      window: {
        'm7g.large': {
          'ap-northeast-2a': [[T - 8 * D, 1], [T - 2 * D, 2], [T - 3600, 3]],
          'ap-northeast-2b': [[T - 7200, 5]],
          // not an AZ the catalog offers: it must not reach the trend
          'ap-northeast-2z': [[T - 8 * D, 0.01]],
        },
      },
    };

    it('gives each AZ the price in effect 24 hours and 7 days before the prices were collected', () => {
      const azs = typeOf(buildSnapshot(R, { ...full, prices: withWindow }, T + 500), 'm7g.large').azs;
      expect(azs.map((a) => [a.az, a.spot, a.spot1d, a.spot7d])).toEqual([
        ['ap-northeast-2a', 3, 2, 1],
        ['ap-northeast-2b', 5, null, null],
      ]);
    });
    it('gives the type 29 lowest prices six hours apart, ending at the collection time', () => {
      const trend = typeOf(buildSnapshot(R, { ...full, prices: withWindow }, T + 500), 'm7g.large').trend!;
      expect(trend).toHaveLength(29);
      expect(trend[0]).toBe(1);
      // the change two days (eight steps) before the end is in effect from its own time on
      expect(trend[19]).toBe(1);
      expect(trend[20]).toBe(2);
      expect(trend.at(-1)).toBe(3);
    });
    it('measures both back from the collection time when the snapshot is built days after it', () => {
      // a region whose price collection stopped: another job rebuilds the snapshot three days later
      const t = typeOf(buildSnapshot(R, { ...full, prices: withWindow }, T + 3 * D), 'm7g.large');
      expect(t.azs.map((a) => [a.az, a.spot, a.spot1d, a.spot7d])).toEqual([
        ['ap-northeast-2a', 3, 2, 1],
        ['ap-northeast-2b', 5, null, null],
      ]);
      expect([t.trend!.length, t.trend![0], t.trend![19], t.trend![20], t.trend!.at(-1)]).toEqual([29, 1, 1, 2, 3]);
    });
    it('has a null where no offered AZ had a price yet', () => {
      const late: PricesLayer = { ...withWindow, window: { 'm7g.large': { 'ap-northeast-2b': [[T - 7200, 5]] } } };
      const trend = typeOf(buildSnapshot(R, { ...full, prices: late }, T), 'm7g.large').trend!;
      expect(trend.slice(0, 28)).toEqual(Array.from({ length: 28 }, () => null));
      expect(trend.at(-1)).toBe(5);
    });
    it('has no earlier prices and an empty trend for a type the window does not hold', () => {
      const t = typeOf(buildSnapshot(R, { ...full, prices: withWindow }, T), 'g6e.xlarge');
      expect(t.azs.map((a) => [a.spot1d, a.spot7d])).toEqual([[null, null], [null, null]]);
      expect(t.trend).toEqual([]);
    });
    it('has no earlier prices and an empty trend when the layer was written before the window existed', () => {
      const t = typeOf(buildSnapshot(R, full, NOW), 'm7g.large');
      expect(t.azs.map((a) => [a.spot1d, a.spot7d])).toEqual([[null, null], [null, null]]);
      expect(t.trend).toEqual([]);
      expect(typeOf(buildSnapshot(R, { ...full, prices: null }, NOW), 'm7g.large').trend).toEqual([]);
    });
  });

  it('lists the types the catalog offers in the region, sorted by name', () => {
    expect(buildSnapshot(R, full, NOW).types.map((t) => t.type)).toEqual(['c6g.large', 'g6e.xlarge', 'm7g.large']);
    expect(buildSnapshot('us-east-1', { ...full, prices: null, scores: null }, NOW).types.map((t) => t.type)).toEqual(['m7g.large']);
  });
  it('gives an offered AZ without a price a null price', () => {
    expect(typeOf(buildSnapshot(R, full, NOW), 'm7g.large').azs).toEqual([
      { az: 'ap-northeast-2a', azId: 'apne2-az1', spot: 0.03, spotAt: 150, score: null, scoreAt: null, spot1d: null, spot7d: null },
      { az: 'ap-northeast-2b', azId: 'apne2-az2', spot: null, spotAt: null, score: null, scoreAt: null, spot1d: null, spot7d: null },
    ]);
  });
  it('gives a type the score of the region and the time it was collected, and no AZ a score', () => {
    const snap = buildSnapshot(R, full, NOW);
    expect(typeOf(snap, 'g6e.xlarge')).toMatchObject({ score: 9, scoreAt: 290 });
    expect(typeOf(snap, 'm7g.large')).toMatchObject({ score: 8, scoreAt: 292 });
    expect(snap.types.flatMap((t) => t.azs).every((a) => a.score === null && a.scoreAt === null)).toBe(true);
  });
  it('has a null score for an active configuration whose layer entry holds no region score', () => {
    const azOnly: ScoresLayer = { region: R, updatedAt: 300, latest: { 't:g6e.xlarge': { 'apne2-az1': [290, 9] } } };
    expect(typeOf(buildSnapshot(R, { ...full, scores: azOnly }, NOW), 'g6e.xlarge')).toMatchObject({ score: null, scoreAt: null });
  });
  it('leaves out a price for a type or an AZ that the catalog does not have', () => {
    const snap = buildSnapshot(R, full, NOW);
    expect(snap.types.some((t) => t.type === 'zz9.large')).toBe(false);
    expect(typeOf(snap, 'g6e.xlarge').azs.map((a) => a.az)).toEqual(['ap-northeast-2a', 'ap-northeast-2c']);
  });
  it('has a null On-Demand price and a null interruption range when the data is missing', () => {
    const snap = buildSnapshot(R, full, NOW);
    expect(typeOf(snap, 'm7g.large')).toMatchObject({ od: 0.1, interruption: 1 });
    expect(typeOf(snap, 'c6g.large')).toMatchObject({ od: null, interruption: null });
    expect(typeOf(buildSnapshot(R, { ...full, advisor: null }, NOW), 'm7g.large').interruption).toBeNull();
  });
  it('names the score configuration of a type only when that configuration exists', () => {
    expect(typeOf(buildSnapshot(R, full, NOW), 'm7g.large').scoreConfigId).toBe('f:m7g');
    expect(typeOf(buildSnapshot(R, full, NOW), 'g6e.xlarge').scoreConfigId).toBe('t:g6e.xlarge');
    expect(typeOf(buildSnapshot(R, { ...full, configs: {} }, NOW), 'm7g.large').scoreConfigId).toBeNull();
  });
  it('has no score without a scores layer or for a skipped configuration', () => {
    const none = buildSnapshot(R, { ...full, scores: null }, NOW);
    expect(none.types.every((t) => t.score === null && t.scoreAt === null)).toBe(true);
    const snap = buildSnapshot(R, full, NOW);
    expect(typeOf(snap, 'c6g.large')).toMatchObject({ score: null, scoreAt: null });
    expect(snap.scoreConfigs['f:c6g']).toEqual({ kind: 'family', types: ['c6g.large'], state: 'skipped', reason: 'fewer-than-3-sizes' });
  });
  it('leaves out a configuration that no offered type uses any more', () => {
    const stale: ScoreConfigInfo = { kind: 'type', types: ['g9z.xlarge'], state: 'pending', reason: null };
    const snap = buildSnapshot(R, { ...full, configs: { ...configs, 't:g9z.xlarge': stale } }, NOW);
    expect(Object.keys(snap.scoreConfigs).sort()).toEqual(['f:c6g', 'f:m7g', 't:g6e.xlarge']);
  });
  it('takes the layer times from the layers and gives a missing layer null', () => {
    expect(buildSnapshot(R, full, NOW)).toMatchObject({ region: R, builtAt: NOW, pricesAt: 200, scoresAt: 300, advisorAt: 400, catalogAt: 100 });
    expect(buildSnapshot(R, { catalog, prices: null, scores: null, advisor: null, configs: {} }, NOW)).toMatchObject({
      pricesAt: null, scoresAt: null, advisorAt: null, catalogAt: 100,
    });
  });
  it('gives each AZ its name and its ID, ordered by name', () => {
    expect(typeOf(buildSnapshot(R, full, NOW), 'g6e.xlarge').azs).toEqual([
      { az: 'ap-northeast-2a', azId: 'apne2-az1', spot: 0.7, spotAt: 160, score: null, scoreAt: null, spot1d: null, spot7d: null },
      { az: 'ap-northeast-2c', azId: 'apne2-az3', spot: 0.8, spotAt: 161, score: null, scoreAt: null, spot1d: null, spot7d: null },
    ]);
  });
});

const snapshotOf = (deps: FakeDeps, region: string) => readJsonGz<RegionSnapshot>(deps.objects, snapshotKey(region));
const state = (info: ScoreConfigInfo): ScoreConfigState => ({ ...info, firstOkAt: null, lastOkAt: null, lastErrAt: null, lastErr: null, lastErrKind: null });

describe('writeSnapshot', () => {
  it('writes gzip JSON with the build time as metadata', async () => {
    const deps = fakeDeps({ now: NOW });
    await writeJsonGz(deps.objects, INSTANCE_CATALOG_KEY, catalog);
    await writeJsonGz(deps.objects, pricesLayerKey(R), prices);
    await writeJsonGz(deps.objects, scoresLayerKey(R), scores);
    await writeJsonGz(deps.objects, ADVISOR_LAYER_KEY, advisor);
    for (const [id, info] of Object.entries(configs)) await deps.table.putItem(PK_SCORE_CONFIG, `${R}#${id}`, state(info));
    await deps.table.putItem(PK_SCORE_CONFIG, 'us-east-1#f:r7g', state({ kind: 'family', types: ['r7g.large'], state: 'pending', reason: null }));
    await writeSnapshot(deps, R);
    const res = await deps.objects.get(snapshotKey(R));
    if (res.status !== 'ok') throw new Error('no snapshot object');
    expect(res.metadata['built-at']).toBe(String(NOW));
    expect(await snapshotOf(deps, R)).toEqual(buildSnapshot(R, full, NOW));
  });
  it('fails without writing when there is no catalog yet', async () => {
    const deps = fakeDeps({ now: NOW });
    await writeJsonGz(deps.objects, pricesLayerKey(R), prices);
    await expect(writeSnapshot(deps, R)).rejects.toThrow('snapshot: catalog missing');
    expect(await snapshotOf(deps, R)).toBeNull();
  });
  it('fails without writing for a region the catalog does not have', async () => {
    const deps = fakeDeps({ now: NOW });
    await writeJsonGz(deps.objects, INSTANCE_CATALOG_KEY, catalog);
    await expect(writeSnapshot(deps, 'us-west-2')).rejects.toThrow('snapshot: catalog has no entry for us-west-2');
    expect(await snapshotOf(deps, 'us-west-2')).toBeNull();
  });
});

const OPTS = { ...DEFAULT_SCORE_OPTS, spacingMs: 0 };
const SEOUL_AZ_IDS = ['apne2-az1', 'apne2-az2', 'apne2-az3', 'apne2-az4'];
const jobDeps = () =>
  fakeDeps({
    now: NOW,
    ec2: { regionScores: async (regions) => regions.map((region) => ({ region, score: 7 })) },
    fetchJson: async () => fixture('advisor/spot-advisor.json'),
  });
function failSnapshotWrites(deps: FakeDeps): void {
  const put = deps.objects.put.bind(deps.objects);
  deps.objects.put = async (key, body, meta) => {
    if (key.startsWith('snapshots/')) throw new Error('snapshot write refused');
    return put(key, body, meta);
  };
}
const statusOf = (deps: FakeDeps, sk: string) => deps.table.getItem<CollectStatus>(PK_COLLECT, sk);

describe('jobs and the snapshot', () => {
  it('rebuilds the snapshot after each job with the values that job collected', async () => {
    const deps = jobDeps();
    expect((await runCatalog(deps)).failed).toEqual([]);
    let snap = (await snapshotOf(deps, R))!;
    expect(snap.types.length).toBe(10);
    expect(snap).toMatchObject({ catalogAt: NOW, pricesAt: null, scoresAt: null, advisorAt: null });
    expect(await snapshotOf(deps, 'us-east-1')).not.toBeNull();

    deps.clock.now = NOW + 60;
    await runPrices(deps, R);
    snap = (await snapshotOf(deps, R))!;
    expect(snap.pricesAt).toBe(NOW + 60);
    expect(typeOf(snap, 'm7g.large').azs.every((a) => typeof a.spot === 'number')).toBe(true);

    deps.clock.now = NOW + 120;
    await runAdvisor(deps);
    snap = (await snapshotOf(deps, R))!;
    expect(snap.advisorAt).toBe(NOW + 120);
    expect(snap.types.some((t) => t.interruption !== null)).toBe(true);
    expect((await snapshotOf(deps, 'us-east-1'))!.advisorAt).toBe(NOW + 120);

    deps.clock.now = NOW + 180;
    await runScores(deps, OPTS);
    snap = (await snapshotOf(deps, R))!;
    expect(snap.scoresAt).toBe(NOW + 180);
    const gpu = typeOf(snap, 'g6e.4xlarge');
    expect(gpu.scoreConfigId).toBe('t:g6e.4xlarge');
    expect(gpu).toMatchObject({ score: 7, scoreAt: NOW + 180 });
    expect(gpu.azs.length).toBeGreaterThan(0);
    expect(gpu.azs.every((a) => a.score === null && a.scoreAt === null)).toBe(true);
    expect(snap.scoreConfigs['t:g6e.4xlarge']).toMatchObject({ kind: 'type', state: 'active' });
  });

  it('rebuilds the snapshot after a backfill', async () => {
    const deps = jobDeps();
    await runCatalog(deps);
    deps.clock.now = NOW + 60;
    await runBackfill(deps, R);
    expect((await snapshotOf(deps, R))!.pricesAt).toBe(NOW + 60);
  });

  it('reports the catalog job as failed for a region whose snapshot cannot be written, and keeps the catalog', async () => {
    const deps = jobDeps();
    failSnapshotWrites(deps);
    expect((await runCatalog(deps)).failed).toEqual(FIXTURE_REGIONS);
    expect(await readJsonGz(deps.objects, INSTANCE_CATALOG_KEY)).not.toBeNull();
    expect(await statusOf(deps, `catalog#${R}`)).toMatchObject({ okAt: null, err: expect.stringContaining('snapshot write refused') });
  });

  it('reports the prices and backfill jobs as failed for that region, and keeps the prices layer', async () => {
    for (const job of ['prices', 'backfill'] as const) {
      const deps = jobDeps();
      await runCatalog(deps);
      failSnapshotWrites(deps);
      deps.clock.now = NOW + 60;
      const run = job === 'prices' ? (region: string) => runPrices(deps, region) : (region: string) => runBackfill(deps, region);
      expect((await runPerRegion(deps, job, run)).failed).toEqual(FIXTURE_REGIONS);
      expect((await readJsonGz<PricesLayer>(deps.objects, pricesLayerKey(R)))!.updatedAt).toBe(NOW + 60);
      expect(await statusOf(deps, `${job}#${R}`)).toMatchObject({ okAt: null, err: expect.stringContaining('snapshot write refused') });
    }
  });

  it('reports the advisor job as failed, and keeps the advisor layer', async () => {
    const deps = jobDeps();
    await runCatalog(deps);
    failSnapshotWrites(deps);
    deps.clock.now = NOW + 60;
    expect((await runOnce(deps, 'advisor', () => runAdvisor(deps))).failed).toEqual(['all']);
    expect((await readJsonGz<AdvisorLayer>(deps.objects, ADVISOR_LAYER_KEY))!.fetchedAt).toBe(NOW + 60);
    expect((await statusOf(deps, 'advisor#all'))!.err).toContain('snapshot failed for ap-northeast-2, us-east-1');
  });

  it('reports the scores job as failed, and keeps the scores layer and the rollout item', async () => {
    const deps = jobDeps();
    await runCatalog(deps);
    failSnapshotWrites(deps);
    deps.clock.now = NOW + 60;
    expect((await runOnce(deps, 'scores', () => runScores(deps, OPTS))).failed).toEqual(['all']);
    expect((await readJsonGz<ScoresLayer>(deps.objects, scoresLayerKey(R)))!.updatedAt).toBe(NOW + 60);
    expect(await deps.table.getItem(PK_COLLECT, SK_ROLLOUT)).toMatchObject({ lastRunAt: NOW + 60 });
  });

  it('writes no snapshot when the scores run is skipped by the interval', async () => {
    const deps = jobDeps();
    await runCatalog(deps);
    await runScores(deps, OPTS);
    failSnapshotWrites(deps);
    deps.clock.now = NOW + 60;
    expect((await runOnce(deps, 'scores', () => runScores(deps, OPTS))).failed).toEqual([]);
  });
});
