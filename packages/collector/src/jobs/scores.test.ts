import { REGION_SCORE_KEY } from '@spot-monitor/shared';
import type { InstanceCatalog, InstanceSpec, ModelCatalog, RegionSnapshot } from '@spot-monitor/shared';
import {
  INSTANCE_CATALOG_KEY, MODEL_CATALOG_KEY, PK_COLLECT, PK_SCORE_CONFIG, SK_ROLLOUT, readJsonGz, scoreSeriesPk, scoresLayerKey, snapshotKey, writeJsonGz,
} from '@spot-monitor/store';
import { describe, expect, it } from 'vitest';
import type { ScoresLayer } from '../layers.js';
import { DEFAULT_SCORE_OPTS } from '../scoreConfigs.js';
import type { Rollout, ScoreConfigState } from '../scoreConfigs.js';
import { runOnce } from '../runJob.js';
import type { CollectStatus } from '../runJob.js';
import { fakeDeps } from '../testing/fakes.js';
import { runScores } from './scores.js';

const HOME = 'ap-northeast-2';
/** one endpoint, the home region; the tests of several endpoints are in their own block */
const OPTS = { ...DEFAULT_SCORE_OPTS, spacingMs: 0, endpoints: [HOME] };
const T0 = 1797638400 + 300; // 2026-12-19T00:05:00Z
const R1 = 'us-east-1';
const R2 = 'us-west-2';
const gpu = (type: string, mem: number): InstanceSpec => ({ type, family: type.split('.')[0]!, size: type.split('.')[1]!, vcpu: 4, memMiB: 16384, arch: ['x86_64'], gpu: { name: 'X', maker: 'NVIDIA', count: 1, memMiBEach: mem, memMiBTotal: mem } });
const TYPES = ['g6e.xlarge', 'g6e.2xlarge', 'g6e.4xlarge'];
/** regions: region -> GPU types offered there. A type named earlier has less GPU memory, so it is asked for first. */
const catalogOf = (regions: Record<string, string[]>): InstanceCatalog => {
  const types = [...new Set(Object.values(regions).flat())];
  return {
    builtAt: 1,
    specs: Object.fromEntries(types.map((t, i) => [t, gpu(t, 40000 + i)])),
    regions: Object.fromEntries(
      Object.entries(regions).map(([r, offered]) => [r, { azs: { az1: `${r}a`, az2: `${r}b` }, offerings: Object.fromEntries(offered.map((t) => [t, ['az1', 'az2']])), onDemand: {} }]),
    ),
  };
};
const catalog = catalogOf({ [R1]: TYPES, [R2]: TYPES });
type Answer = Array<{ region: string; score: number }> | Error;
/** the same score for every region the request names */
const every = (score: number) => (regions: string[]): Answer => regions.map((region) => ({ region, score }));

async function setup(answer: (regions: string[], types: string[]) => Answer, opts: { catalog?: InstanceCatalog | null } = {}) {
  const calls: Array<{ regions: string[]; types: string[] }> = [];
  const deps = fakeDeps({
    regions: [R1, R2], now: T0,
    ec2: {
      async regionScores(regions, types) {
        calls.push({ regions, types });
        const a = answer(regions, types);
        if (a instanceof Error) throw a;
        return a;
      },
    },
  });
  if (opts.catalog !== null) await writeJsonGz(deps.objects, INSTANCE_CATALOG_KEY, opts.catalog ?? catalog);
  return { deps, calls };
}
const awsError = (name: string, status: number, message = name) => Object.assign(new Error(message), { name, $metadata: { httpStatusCode: status } });
const layerOf = (deps: ReturnType<typeof fakeDeps>, region: string) => readJsonGz<ScoresLayer>(deps.objects, scoresLayerKey(region));
const seriesOf = (deps: ReturnType<typeof fakeDeps>, region: string, id: string) =>
  deps.table.queryDays(scoreSeriesPk(region, id, REGION_SCORE_KEY), '2026-12-01', '2026-12-31');
const configState = (deps: ReturnType<typeof fakeDeps>, sk: string) => deps.table.getItem<ScoreConfigState>(PK_SCORE_CONFIG, sk);
const rolloutOf = async (deps: ReturnType<typeof fakeDeps>) => (await deps.table.getItem<Rollout>(PK_COLLECT, SK_ROLLOUT))!;

describe('runScores', () => {
  it('asks once for a type, naming every region that offers it', async () => {
    const { deps, calls } = await setup(every(7));
    expect(await runScores(deps, OPTS)).toEqual({ count: 6 });
    expect(calls).toEqual(TYPES.map((type) => ({ regions: [R1, R2], types: [type] })));
  });
  it('writes the score of each region to the layer and the series of that region', async () => {
    const { deps } = await setup((regions) => regions.map((region) => ({ region, score: region === R1 ? 9 : 4 })));
    await runScores(deps, OPTS);
    expect((await layerOf(deps, R1))!.latest['t:g6e.xlarge']).toEqual({ [REGION_SCORE_KEY]: [T0, 9] });
    expect((await layerOf(deps, R2))!.latest['t:g6e.xlarge']).toEqual({ [REGION_SCORE_KEY]: [T0, 4] });
    expect(await seriesOf(deps, R2, 't:g6e.xlarge')).toEqual([{ pk: scoreSeriesPk(R2, 't:g6e.xlarge', REGION_SCORE_KEY), day: '2026-12-19', points: [[T0, 4]] }]);
  });
  it('appends a point only for a region whose score changed on the same UTC day', async () => {
    let west = 5;
    const { deps } = await setup((regions) => regions.map((region) => ({ region, score: region === R1 ? 9 : west })));
    await runScores(deps, OPTS);
    deps.clock.now = T0 + 1800;
    west = 6;
    await runScores(deps, OPTS);
    expect((await seriesOf(deps, R1, 't:g6e.xlarge'))[0]!.points).toEqual([[T0, 9]]);
    expect((await seriesOf(deps, R2, 't:g6e.xlarge'))[0]!.points).toEqual([[T0, 5], [T0 + 1800, 6]]);
  });
  it('gives an unchanged score the collection time of this run in the layer', async () => {
    const { deps } = await setup(every(9));
    await runScores(deps, OPTS);
    deps.clock.now = T0 + 1800;
    await runScores(deps, OPTS);
    const layer = (await layerOf(deps, R1))!;
    expect(layer.updatedAt).toBe(T0 + 1800);
    expect(layer.latest['t:g6e.xlarge']).toEqual({ [REGION_SCORE_KEY]: [T0 + 1800, 9] });
  });
  it('appends a point for every region on the first run of a new UTC day', async () => {
    const { deps } = await setup(every(9));
    await runScores(deps, OPTS);
    deps.clock.now = T0 + 86400;
    await runScores(deps, OPTS);
    const days = await seriesOf(deps, R1, 't:g6e.xlarge');
    expect(days.map((d) => d.day)).toEqual(['2026-12-19', '2026-12-20']);
    expect(days[1]!.points).toEqual([[T0 + 86400, 9]]);
  });
  it('leaves a region that the answer does not name without a value, and drops a region that was not asked for', async () => {
    let partial = false;
    const { deps } = await setup((regions) => (partial ? [{ region: R1, score: 8 }, { region: 'eu-west-1', score: 3 }] : every(7)(regions)));
    await runScores(deps, OPTS);
    partial = true;
    deps.clock.now = T0 + 1800;
    expect(await runScores(deps, OPTS)).toEqual({ count: 3 });
    expect((await layerOf(deps, R1))!.latest['t:g6e.xlarge']).toEqual({ [REGION_SCORE_KEY]: [T0 + 1800, 8] });
    const west = (await layerOf(deps, R2))!;
    expect(west.latest).toEqual({});
    expect(west.updatedAt).toBe(T0 + 1800);
    // the request itself succeeded, so the configuration of the unnamed region stays collected
    expect(await configState(deps, `${R2}#t:g6e.xlarge`)).toMatchObject({ state: 'active', lastOkAt: T0 + 1800, lastErrAt: null });
    expect((await seriesOf(deps, R2, 't:g6e.xlarge'))[0]!.points).toEqual([[T0, 7]]);
    expect(await layerOf(deps, 'eu-west-1')).toBeNull();
    expect(await seriesOf(deps, 'eu-west-1', 't:g6e.xlarge')).toEqual([]);
  });
  it('removes the AZ scores that the first scheme left in the layer', async () => {
    const { deps } = await setup(every(7));
    const old: ScoresLayer = {
      region: R1, updatedAt: T0 - 600,
      latest: { 't:g6e.xlarge': { 'use1-az1': [T0 - 600, 4], 'use1-az2': [T0 - 600, 2] }, 't:g4dn.xlarge': { 'use1-az1': [T0 - 600, 5] } },
    };
    await writeJsonGz(deps.objects, scoresLayerKey(R1), old);
    await runScores(deps, OPTS);
    const layer = (await layerOf(deps, R1))!;
    expect(Object.keys(layer.latest).sort()).toEqual(['t:g6e.2xlarge', 't:g6e.4xlarge', 't:g6e.xlarge']);
    expect(layer.latest['t:g6e.xlarge']).toEqual({ [REGION_SCORE_KEY]: [T0, 7] });
  });
  it('keeps the last score of a request that fails in this run', async () => {
    let fail = false;
    const { deps } = await setup((regions, types) => (fail && types[0] === 'g6e.xlarge' ? new Error('connect ETIMEDOUT') : every(7)(regions)));
    await runScores(deps, OPTS);
    fail = true;
    deps.clock.now = T0 + 1800;
    await runScores(deps, OPTS);
    const layer = (await layerOf(deps, R1))!;
    expect(layer.latest['t:g6e.xlarge']).toEqual({ [REGION_SCORE_KEY]: [T0, 7] });
    expect(layer.latest['t:g6e.2xlarge']).toEqual({ [REGION_SCORE_KEY]: [T0 + 1800, 7] });
  });
  it('stops adding new requests after a limit error and still sends the used ones', async () => {
    let limit = false;
    const { deps, calls } = await setup((regions, types) => (limit && types[0] !== 'g6e.xlarge' ? awsError('MaxConfigLimitExceeded', 400) : every(7)(regions)));
    await runScores(deps, { ...OPTS, newPerRun: 1 }); // the request for g6e.xlarge
    calls.length = 0;
    limit = true;
    deps.clock.now = T0 + 1800;
    await runScores(deps, { ...OPTS, newPerRun: 4 });
    // the used request, then one new request that hits the limit; the other new one is not tried
    expect(calls.map((c) => c.types[0])).toEqual(['g6e.xlarge', 'g6e.2xlarge']);
    expect(await rolloutOf(deps)).toMatchObject({ lastLimitErrAt: T0 + 1800, intervalSec: 1800, newCount: 1 });
    const failed = (await deps.table.queryItems<ScoreConfigState>(PK_SCORE_CONFIG)).filter((s) => s.lastErrKind === 'limit');
    expect(failed.map((s) => s.sk).sort()).toEqual([`${R1}#t:g6e.2xlarge`, `${R2}#t:g6e.2xlarge`]);
    expect(failed.every((s) => s.state === 'pending' && s.lastErrAt === T0 + 1800)).toBe(true);
    // 24 hours have not passed: the next run adds nothing
    calls.length = 0;
    deps.clock.now = T0 + 3600;
    await runScores(deps, { ...OPTS, newPerRun: 4 });
    expect(calls.map((c) => c.types[0])).toEqual(['g6e.xlarge']);
  });
  it('counts a request the service answered as used, and keeps the other region, when the series of one region cannot be written', async () => {
    const { deps } = await setup(every(7));
    const append = deps.table.appendPoints.bind(deps.table);
    // a storage error whose words would read as the limit of the account if it were taken for the answer of the service
    deps.table.appendPoints = async (pk, day, points) => {
      if (pk === scoreSeriesPk(R2, 't:g6e.xlarge', REGION_SCORE_KEY)) throw awsError('ProvisionedThroughputExceededException', 400, 'rate exceeded');
      return append(pk, day, points);
    };
    await expect(runScores(deps, OPTS)).rejects.toThrow('scores: 1 score series write failed, first us-west-2 t:g6e.xlarge: ProvisionedThroughputExceededException: rate exceeded');
    for (const region of [R1, R2]) {
      expect(await configState(deps, `${region}#t:g6e.xlarge`)).toMatchObject({ state: 'active', req: `g6e.xlarge@${R1},${R2}`, lastOkAt: T0, lastErrKind: null });
    }
    // every request was sent and counted once; nothing reads as the limit
    expect(await rolloutOf(deps)).toMatchObject({ lastLimitErrAt: null, newCount: 3 });
    expect((await layerOf(deps, R1))!.latest['t:g6e.xlarge']).toEqual({ [REGION_SCORE_KEY]: [T0, 7] });
    expect((await layerOf(deps, R2))!.latest['t:g6e.2xlarge']).toEqual({ [REGION_SCORE_KEY]: [T0, 7] });
    // the region whose point was not written shows no new value, so the next run writes the point
    expect((await layerOf(deps, R2))!.latest['t:g6e.xlarge']).toBeUndefined();

    deps.table.appendPoints = append;
    deps.clock.now = T0 + 1800;
    expect(await runScores(deps, OPTS)).toEqual({ count: 6 });
    expect(await seriesOf(deps, R2, 't:g6e.xlarge')).toEqual([{ pk: scoreSeriesPk(R2, 't:g6e.xlarge', REGION_SCORE_KEY), day: '2026-12-19', points: [[T0 + 1800, 7]] }]);
    expect(await configState(deps, `${R2}#t:g6e.xlarge`)).toMatchObject({ state: 'active', req: `g6e.xlarge@${R1},${R2}` });
  });
  it('puts a configuration whose stored reason to skip it no longer holds back to waiting, even in a run without room for it', async () => {
    const { deps, calls } = await setup(every(7));
    for (const region of [R1, R2]) {
      await deps.table.putItem(PK_SCORE_CONFIG, `${region}#t:g6e.4xlarge`, {
        kind: 'type', types: ['g6e.4xlarge'], state: 'skipped', reason: 'old-generation', firstOkAt: null, lastOkAt: null, lastErrAt: null, lastErr: null, lastErrKind: null, req: null,
      } satisfies ScoreConfigState);
    }
    await runScores(deps, { ...OPTS, newPerRun: 0 });
    expect(calls).toEqual([]);
    for (const region of [R1, R2]) expect(await configState(deps, `${region}#t:g6e.4xlarge`)).toMatchObject({ state: 'pending', reason: null });
  });
  it('records a throttling error on the configurations of that request only', async () => {
    const { deps } = await setup((regions, types) => (types[0] === 'g6e.2xlarge' ? awsError('RequestLimitExceeded', 503) : every(7)(regions)));
    expect(await runScores(deps, OPTS)).toEqual({ count: 4 });
    for (const region of [R1, R2]) {
      expect(await configState(deps, `${region}#t:g6e.2xlarge`)).toMatchObject({ state: 'pending', lastErrAt: T0, lastErr: 'RequestLimitExceeded: RequestLimitExceeded', lastErrKind: 'throttle', firstOkAt: null });
    }
    expect(await configState(deps, `${R1}#t:g6e.4xlarge`)).toMatchObject({ state: 'active', firstOkAt: T0, lastOkAt: T0, lastErr: null });
    expect((await rolloutOf(deps)).lastLimitErrAt).toBeNull();
  });
  it('doubles the interval when a used request hits the limit', async () => {
    let limit = false;
    const { deps } = await setup((regions) => (limit ? awsError('MaxConfigLimitExceeded', 400) : every(7)(regions)));
    await runScores(deps, OPTS);
    limit = true;
    deps.clock.now = T0 + 1800;
    // nothing was collected, so the run is reported as failed after its writes
    await expect(runScores(deps, OPTS)).rejects.toThrow(/no request succeeded/);
    expect(await rolloutOf(deps)).toMatchObject({ intervalSec: 3600, lastLimitErrAt: T0 + 1800 });
    expect(await configState(deps, `${R1}#t:g6e.xlarge`)).toMatchObject({ state: 'active', lastOkAt: T0, lastErrAt: T0 + 1800, lastErrKind: 'limit' });
  });
  it('keeps a region up to date when every request that names another region fails, then reports that region', async () => {
    let failR1 = false;
    const { deps } = await setup((regions) => (failR1 && regions.includes(R1) ? new Error('connect ETIMEDOUT') : every(7)(regions)), {
      catalog: catalogOf({ [R1]: ['g6e.8xlarge'], [R2]: ['g6e.xlarge'] }),
    });
    await runScores(deps, OPTS);
    failR1 = true;
    deps.clock.now = T0 + 1800;
    await expect(runScores(deps, OPTS)).rejects.toThrow(`scores: no request succeeded in ${R1} (1 failed): Error: connect ETIMEDOUT`);
    expect((await layerOf(deps, R1))!.updatedAt).toBe(T0);
    expect((await layerOf(deps, R2))!.updatedAt).toBe(T0 + 1800);
    // the states and the rollout of the run are written before it is reported as failed
    expect(await configState(deps, `${R1}#t:g6e.8xlarge`)).toMatchObject({ state: 'active', lastOkAt: T0, lastErrAt: T0 + 1800, lastErrKind: 'other' });
    expect((await rolloutOf(deps)).lastRunAt).toBe(T0 + 1800);
  });
  it('records a run without any answer in the collect status and keeps the time of the last success', async () => {
    let fail = false;
    const { deps } = await setup((regions) => (fail ? new Error('connect ETIMEDOUT') : every(7)(regions)));
    const run = () => runOnce(deps, 'scores', () => runScores(deps, OPTS));
    expect(await run()).toEqual({ failed: [] });
    fail = true;
    deps.clock.now = T0 + 1800;
    expect(await run()).toEqual({ failed: ['all'] });
    const status = (await deps.table.getItem<CollectStatus>(PK_COLLECT, 'scores#all'))!;
    expect(status).toMatchObject({ okAt: T0, count: 6, errAt: T0 + 1800 });
    expect(status.err).toContain(`no request succeeded in ${R1} (3 failed), ${R2} (3 failed): Error: connect ETIMEDOUT`);
  });
  it('leaves the collect status as it is when the run is skipped for the interval', async () => {
    const { deps } = await setup(every(7));
    const run = () => runOnce(deps, 'scores', () => runScores(deps, OPTS));
    await run();
    deps.clock.now = T0 + 600;
    expect(await run()).toEqual({ failed: [] });
    expect(await deps.table.getItem<CollectStatus>(PK_COLLECT, 'scores#all')).toMatchObject({ okAt: T0, count: 6 });
  });
  it('writes the configuration states with the request that answered, and counts requests in the rollout item', async () => {
    const { deps } = await setup(every(7));
    await runScores(deps, OPTS);
    const states = await deps.table.queryItems<ScoreConfigState>(PK_SCORE_CONFIG);
    expect(states.length).toBe(6);
    expect(states.every((s) => s.kind === 'type' && s.state === 'active' && s.reason === null && s.firstOkAt === T0 && s.lastOkAt === T0)).toBe(true);
    expect((await configState(deps, `${R2}#t:g6e.xlarge`))!.req).toBe(`g6e.xlarge@${R1},${R2}`);
    expect(await deps.table.getItem(PK_COLLECT, SK_ROLLOUT)).toEqual({
      intervalSec: 1800, lastRunAt: T0, lastLimitErrAt: null, newDay: '2026-12-19', newCount: 3, gpuAllActiveAt: T0, maxActive: null, limitAt: {},
    });
  });
  it('does not ask for an old generation and records the reason', async () => {
    const { deps, calls } = await setup(every(7), { catalog: catalogOf({ [R1]: ['g4dn.xlarge', 'g6e.xlarge'], [R2]: ['g6e.xlarge'] }) });
    await runScores(deps, OPTS);
    expect(calls).toEqual([{ regions: [R1, R2], types: ['g6e.xlarge'] }]);
    expect(await configState(deps, `${R1}#t:g4dn.xlarge`)).toMatchObject({ state: 'skipped', reason: 'old-generation', firstOkAt: null });
  });
  it('puts a collected configuration back in line when another region begins to offer its type', async () => {
    const { deps, calls } = await setup(every(7), { catalog: catalogOf({ [R1]: ['g6e.xlarge'], [R2]: ['g6e.2xlarge'] }) });
    await runScores(deps, OPTS);
    await writeJsonGz(deps.objects, INSTANCE_CATALOG_KEY, catalogOf({ [R1]: ['g6e.xlarge'], [R2]: ['g6e.2xlarge', 'g6e.xlarge'] }));
    calls.length = 0;
    deps.clock.now = T0 + 1800;
    await runScores(deps, { ...OPTS, newPerRun: 0 }); // no new request may be sent
    expect(calls).toEqual([{ regions: [R2], types: ['g6e.2xlarge'] }]);
    // the score it had was the answer to another request: it is not shown as the current one
    expect(await configState(deps, `${R1}#t:g6e.xlarge`)).toMatchObject({ state: 'pending', firstOkAt: T0 });
    const snap = (await readJsonGz<RegionSnapshot>(deps.objects, snapshotKey(R1)))!;
    expect(snap.types.find((t) => t.type === 'g6e.xlarge')).toMatchObject({ score: null, scoreAt: null });
    calls.length = 0;
    deps.clock.now = T0 + 3600;
    await runScores(deps, OPTS);
    expect(calls).toContainEqual({ regions: [R1, R2], types: ['g6e.xlarge'] });
    expect(await configState(deps, `${R1}#t:g6e.xlarge`)).toMatchObject({ state: 'active', req: `g6e.xlarge@${R1},${R2}` });
    // two requests on the first run, one for the request with the new region list
    expect((await rolloutOf(deps)).newCount).toBe(3);
  });
  it('asks for nothing before the interval has passed', async () => {
    const { deps, calls } = await setup(every(7));
    await runScores(deps, OPTS);
    calls.length = 0;
    deps.clock.now = T0 + 600;
    expect(await runScores(deps, OPTS)).toEqual({ count: 0, skipped: true });
    expect(calls).toEqual([]);
    expect((await rolloutOf(deps)).lastRunAt).toBe(T0);
  });
  it('fails without asking when there is no catalog yet', async () => {
    const { deps, calls } = await setup(every(7), { catalog: null });
    await expect(runScores(deps, OPTS)).rejects.toThrow('scores: catalog missing');
    expect(calls).toEqual([]);
  });
});

describe('runScores: several endpoints', () => {
  const EAST = 'us-east-1';
  const BOTH = { ...OPTS, endpoints: [HOME, EAST] };
  const limitError = () => awsError('MaxConfigLimitExceeded', 400);
  /** answer(via, type): the answer of one endpoint to the request for one type */
  async function setupVia(answer: (via: string, type: string) => Answer | number) {
    const calls: string[] = [];
    const deps = fakeDeps({
      regions: [R1, R2], now: T0,
      ec2: {
        async regionScores(regions, types, via) {
          calls.push(`${types[0]}@${via}`);
          const a = answer(via, types[0]!);
          if (a instanceof Error) throw a;
          return typeof a === 'number' ? regions.map((region) => ({ region, score: a })) : a;
        },
      },
    });
    await writeJsonGz(deps.objects, INSTANCE_CATALOG_KEY, catalog);
    return { deps, calls };
  }
  const viaOf = async (deps: ReturnType<typeof fakeDeps>, type: string) => (await configState(deps, `${R1}#t:${type}`))!.via;

  it('sends new requests to the endpoints in turn and the used ones back to the endpoint that answered', async () => {
    const { deps, calls } = await setupVia(() => 7);
    await runScores(deps, BOTH);
    expect(calls).toEqual([`g6e.xlarge@${HOME}`, `g6e.2xlarge@${EAST}`, `g6e.4xlarge@${HOME}`]);
    expect(await viaOf(deps, 'g6e.2xlarge')).toBe(EAST);
    expect((await configState(deps, `${R2}#t:g6e.2xlarge`))!.via).toBe(EAST);
    calls.length = 0;
    deps.clock.now = T0 + 1800;
    await runScores(deps, BOTH);
    expect(calls).toEqual([`g6e.xlarge@${HOME}`, `g6e.2xlarge@${EAST}`, `g6e.4xlarge@${HOME}`]);
  });
  it('sends a request whose state names no endpoint to the home endpoint', async () => {
    const { deps, calls } = await setupVia(() => 7);
    await runScores(deps, OPTS);
    for (const s of await deps.table.queryItems<ScoreConfigState>(PK_SCORE_CONFIG)) {
      const { sk, via: _via, ...rest } = s;
      await deps.table.putItem(PK_SCORE_CONFIG, sk, rest);
    }
    calls.length = 0;
    deps.clock.now = T0 + 1800;
    await runScores(deps, { ...OPTS, endpoints: [EAST, HOME] });
    expect(calls).toEqual([`g6e.xlarge@${HOME}`, `g6e.2xlarge@${HOME}`, `g6e.4xlarge@${HOME}`]);
  });
  it('tries a new request at the next endpoint when one refuses for the limit, and leaves that endpoint out for 24 hours', async () => {
    // the home endpoint takes one new request, then refuses new ones
    const used = new Set<string>();
    const { deps, calls } = await setupVia((via, type) => {
      if (via !== HOME || used.has(type)) return 7;
      if (used.size >= 1) return limitError();
      used.add(type);
      return 7;
    });
    await runScores(deps, { ...BOTH, newPerRun: 3 });
    expect(calls).toEqual([`g6e.xlarge@${HOME}`, `g6e.2xlarge@${EAST}`, `g6e.4xlarge@${HOME}`, `g6e.4xlarge@${EAST}`]);
    expect(await configState(deps, `${R1}#t:g6e.4xlarge`)).toMatchObject({ state: 'active', via: EAST, lastErrKind: null, lastErrAt: null });
    expect(await rolloutOf(deps)).toMatchObject({ lastLimitErrAt: T0, limitAt: { [HOME]: T0 }, newCount: 3, intervalSec: 1800 });
    expect(deps.logs).toContainEqual(expect.objectContaining({ config: 't:g6e.4xlarge', via: HOME, ok: false, kind: 'limit' }));
  });
  it('adds new requests at an open endpoint while the home endpoint waits after its limit error', async () => {
    const { deps, calls } = await setupVia(() => 7);
    await runScores(deps, { ...OPTS, newPerRun: 1 });
    // what the job of one endpoint left: the time of the last limit error, without endpoint times
    await deps.table.putItem(PK_COLLECT, SK_ROLLOUT, { ...(await rolloutOf(deps)), lastLimitErrAt: T0, limitAt: undefined });
    calls.length = 0;
    deps.clock.now = T0 + 1800;
    await runScores(deps, BOTH);
    expect(calls).toEqual([`g6e.xlarge@${HOME}`, `g6e.2xlarge@${EAST}`, `g6e.4xlarge@${EAST}`]);
    expect((await rolloutOf(deps)).limitAt).toEqual({ [HOME]: T0 });
  });
  it('stops adding new requests once every endpoint has refused, and records the limit on the request that was refused', async () => {
    const { deps, calls } = await setupVia((_via, type) => (type === 'g6e.xlarge' ? 7 : limitError()));
    await runScores(deps, BOTH);
    expect(calls).toEqual([`g6e.xlarge@${HOME}`, `g6e.2xlarge@${EAST}`, `g6e.2xlarge@${HOME}`]);
    expect(await configState(deps, `${R1}#t:g6e.2xlarge`)).toMatchObject({ state: 'pending', lastErrKind: 'limit', lastErrAt: T0 });
    expect(await configState(deps, `${R1}#t:g6e.4xlarge`)).toMatchObject({ state: 'pending', lastErrKind: null });
    expect(await rolloutOf(deps)).toMatchObject({ lastLimitErrAt: T0, limitAt: { [HOME]: T0, [EAST]: T0 }, newCount: 1 });
    // nothing new for 24 hours, at either endpoint
    calls.length = 0;
    deps.clock.now = T0 + 1800;
    await runScores(deps, BOTH);
    expect(calls).toEqual([`g6e.xlarge@${HOME}`]);
  });
  it('sends no new request in the same run to an endpoint that refused a used request for the limit', async () => {
    // the endpoint that refuses is the first of the list, where the next new request would go
    const eastFirst = { ...OPTS, endpoints: [EAST, HOME] };
    let limit = false;
    const { deps, calls } = await setupVia((via, type) => (limit && via === EAST && type === 'g6e.xlarge' ? limitError() : 7));
    await runScores(deps, { ...eastFirst, newPerRun: 2 });
    expect(calls).toEqual([`g6e.xlarge@${EAST}`, `g6e.2xlarge@${HOME}`]);
    limit = true;
    calls.length = 0;
    deps.clock.now = T0 + 1800;
    await runScores(deps, eastFirst);
    // the two used requests, then the new one, which goes to the home endpoint
    expect(calls).toEqual([`g6e.xlarge@${EAST}`, `g6e.2xlarge@${HOME}`, `g6e.4xlarge@${HOME}`]);
    expect(await rolloutOf(deps)).toMatchObject({ limitAt: { [EAST]: T0 + 1800 }, intervalSec: 3600 });
  });
});

describe('runScores: the types that serve a catalog model', () => {
  const GiB = 2 ** 30;
  const SMALL = 'g6e.xlarge';
  const LARGE = 'g6e.2xlarge';
  // 16000 MiB and 48000 MiB of GPU memory: without a model catalog the smaller one is asked for first
  const two: InstanceCatalog = {
    ...catalogOf({ [R1]: [SMALL, LARGE], [R2]: [SMALL, LARGE] }),
    specs: { [SMALL]: gpu(SMALL, 16000), [LARGE]: gpu(LARGE, 48000) },
  };
  // 20 GiB of weights and no structure: 26 GiB needed, which only the larger type holds
  const models: ModelCatalog = {
    builtAt: T0,
    models: [{
      id: 'a/b', name: 'B', params: null, arch: null, gated: false, fetchedAt: T0,
      variants: [{ id: 'orig', label: 'BF16', format: 'safetensors', repo: 'a/b', bytes: 20 * GiB, bitsPerParam: null }],
    }],
    skipped: [],
  };
  const ONE = { ...OPTS, newPerRun: 1 };
  const asked = (calls: Array<{ types: string[] }>) => calls.map((c) => c.types.join());

  it('asks first for a type that serves a model', async () => {
    const { deps, calls } = await setup(every(7), { catalog: two });
    await writeJsonGz(deps.objects, MODEL_CATALOG_KEY, models);
    await runScores(deps, ONE);
    expect(asked(calls)).toEqual([LARGE]);
  });
  it('keeps the order by GPU memory without a model catalog', async () => {
    const { deps, calls } = await setup(every(7), { catalog: two });
    await runScores(deps, ONE);
    expect(asked(calls)).toEqual([SMALL]);
  });
  it('goes on asking for a request in use when the model catalog arrives', async () => {
    const { deps, calls } = await setup(every(7), { catalog: two });
    await runScores(deps, ONE);
    await writeJsonGz(deps.objects, MODEL_CATALOG_KEY, models);
    deps.clock.now = T0 + 1800;
    calls.length = 0;
    expect(await runScores(deps, ONE)).toEqual({ count: 4 });
    expect(asked(calls).sort()).toEqual([LARGE, SMALL].sort());
    expect((await configState(deps, `${R1}#t:${SMALL}`))?.state).toBe('active');
  });
  it('reads a model catalog that is not one as no catalog and runs', async () => {
    for (const write of [
      (deps: ReturnType<typeof fakeDeps>) => deps.objects.put(MODEL_CATALOG_KEY, Buffer.from('not gzip'), { contentType: 'application/json', contentEncoding: 'gzip' }),
      (deps: ReturnType<typeof fakeDeps>) => writeJsonGz(deps.objects, MODEL_CATALOG_KEY, { models: 'x' }),
      (deps: ReturnType<typeof fakeDeps>) => writeJsonGz(deps.objects, MODEL_CATALOG_KEY, { models: [{ id: 'a/b' }, null] }),
    ]) {
      const { deps, calls } = await setup(every(7), { catalog: two });
      await write(deps);
      expect(await runScores(deps, ONE)).toEqual({ count: 2 });
      expect(asked(calls)).toEqual([SMALL]);
    }
  });
});
