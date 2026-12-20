import type { InstanceCatalog, InstanceSpec } from '@spot-monitor/shared';
import { INSTANCE_CATALOG_KEY, PK_COLLECT, PK_SCORE_CONFIG, SK_ROLLOUT, readJsonGz, scoreSeriesPk, scoresLayerKey, writeJsonGz } from '@spot-monitor/store';
import { describe, expect, it } from 'vitest';
import type { ScoresLayer } from '../layers.js';
import { DEFAULT_SCORE_OPTS } from '../scoreConfigs.js';
import type { Rollout, ScoreConfigState } from '../scoreConfigs.js';
import { runOnce } from '../runJob.js';
import type { CollectStatus } from '../runJob.js';
import { fakeDeps } from '../testing/fakes.js';
import { runScores } from './scores.js';

const OPTS = { ...DEFAULT_SCORE_OPTS, spacingMs: 0 };
const T0 = 1797638400 + 300; // 2026-12-19T00:05:00Z
const R1 = 'us-east-1';
const R2 = 'us-west-2';
const gpu = (type: string, mem: number): InstanceSpec => ({ type, family: type.split('.')[0]!, size: type.split('.')[1]!, vcpu: 4, memMiB: 16384, arch: ['x86_64'], gpu: { name: 'X', maker: 'NVIDIA', count: 1, memMiBEach: mem, memMiBTotal: mem } });
const TYPES = ['g6e.xlarge', 'g6e.2xlarge', 'g6e.4xlarge'];
const catalog: InstanceCatalog = {
  builtAt: 1,
  specs: Object.fromEntries(TYPES.map((t, i) => [t, gpu(t, 40000 + i)])),
  regions: Object.fromEntries([R1, R2].map((r) => [r, { azs: { az1: `${r}a`, az2: `${r}b` }, offerings: Object.fromEntries(TYPES.map((t) => [t, ['az1', 'az2']])), onDemand: {} }])),
};
type Answer = Array<{ azId: string; score: number }> | Error;

async function setup(answer: (region: string, types: string[]) => Answer, opts: { withCatalog?: boolean } = {}) {
  const calls: Array<{ region: string; types: string[] }> = [];
  const deps = fakeDeps({
    regions: [R1, R2], now: T0,
    ec2: {
      async placementScores(region, types) {
        calls.push({ region, types });
        const a = answer(region, types);
        if (a instanceof Error) throw a;
        return a;
      },
    },
  });
  if (opts.withCatalog !== false) await writeJsonGz(deps.objects, INSTANCE_CATALOG_KEY, catalog);
  return { deps, calls };
}
const awsError = (name: string, status: number, message = name) => Object.assign(new Error(message), { name, $metadata: { httpStatusCode: status } });
const layerOf = (deps: ReturnType<typeof fakeDeps>, region: string) => readJsonGz<ScoresLayer>(deps.objects, scoresLayerKey(region));
const seriesOf = (deps: ReturnType<typeof fakeDeps>, region: string, id: string, azId: string) =>
  deps.table.queryDays(scoreSeriesPk(region, id, azId), '2026-12-01', '2026-12-31');
const configState = (deps: ReturnType<typeof fakeDeps>, sk: string) => deps.table.getItem<ScoreConfigState>(PK_SCORE_CONFIG, sk);

describe('runScores', () => {
  it('appends a point only for an AZ whose score changed on the same UTC day', async () => {
    let az2 = 5;
    const { deps } = await setup(() => [{ azId: 'az1', score: 9 }, { azId: 'az2', score: az2 }]);
    expect(await runScores(deps, OPTS)).toEqual({ count: 12 });
    deps.clock.now = T0 + 1800;
    az2 = 6;
    await runScores(deps, OPTS);
    expect(await seriesOf(deps, R1, 't:g6e.xlarge', 'az1')).toEqual([{ pk: scoreSeriesPk(R1, 't:g6e.xlarge', 'az1'), day: '2026-12-19', points: [[T0, 9]] }]);
    expect((await seriesOf(deps, R1, 't:g6e.xlarge', 'az2'))[0]!.points).toEqual([[T0, 5], [T0 + 1800, 6]]);
  });
  it('gives an unchanged AZ the collection time of this run in the layer', async () => {
    const { deps } = await setup(() => [{ azId: 'az1', score: 9 }]);
    await runScores(deps, OPTS);
    deps.clock.now = T0 + 1800;
    await runScores(deps, OPTS);
    const layer = (await layerOf(deps, R1))!;
    expect(layer.updatedAt).toBe(T0 + 1800);
    expect(layer.latest['t:g6e.xlarge']).toEqual({ az1: [T0 + 1800, 9] });
  });
  it('appends a point for every AZ on the first run of a new UTC day', async () => {
    const { deps } = await setup(() => [{ azId: 'az1', score: 9 }]);
    await runScores(deps, OPTS);
    deps.clock.now = T0 + 86400;
    await runScores(deps, OPTS);
    const days = await seriesOf(deps, R1, 't:g6e.xlarge', 'az1');
    expect(days.map((d) => d.day)).toEqual(['2026-12-19', '2026-12-20']);
    expect(days[1]!.points).toEqual([[T0 + 86400, 9]]);
  });
  it('stops adding new configurations after a limit error and still asks for the active ones', async () => {
    let limit = false;
    const { deps, calls } = await setup((_region, types) => (limit && types[0] !== 'g6e.xlarge' ? awsError('MaxConfigLimitExceeded', 400) : [{ azId: 'az1', score: 7 }]));
    await runScores(deps, { ...OPTS, newPerRun: 2 }); // activates g6e.xlarge in both regions
    calls.length = 0;
    limit = true;
    deps.clock.now = T0 + 1800;
    await runScores(deps, { ...OPTS, newPerRun: 4 });
    // both active configurations, then one new configuration that hits the limit; the rest are not tried
    expect(calls.filter((c) => c.types[0] === 'g6e.xlarge').length).toBe(2);
    expect(calls.filter((c) => c.types[0] !== 'g6e.xlarge').length).toBeLessThanOrEqual(2);
    const rollout = (await deps.table.getItem<Rollout>(PK_COLLECT, SK_ROLLOUT))!;
    expect(rollout).toMatchObject({ lastLimitErrAt: T0 + 1800, intervalSec: 1800, newCount: 2 });
    const failed = (await deps.table.queryItems<ScoreConfigState>(PK_SCORE_CONFIG)).filter((s) => s.lastErrKind === 'limit');
    expect(failed.length).toBeGreaterThanOrEqual(1);
    expect(failed.every((s) => s.state === 'pending' && s.lastErrAt === T0 + 1800)).toBe(true);
    // 24 hours have not passed: the next run adds nothing
    calls.length = 0;
    deps.clock.now = T0 + 3600;
    await runScores(deps, { ...OPTS, newPerRun: 4 });
    expect(calls.map((c) => c.types[0])).toEqual(['g6e.xlarge', 'g6e.xlarge']);
  });
  it('records a throttling error on that configuration only', async () => {
    const { deps } = await setup((region, types) => (region === R1 && types[0] === 'g6e.2xlarge' ? awsError('RequestLimitExceeded', 503) : [{ azId: 'az1', score: 7 }]));
    expect(await runScores(deps, OPTS)).toEqual({ count: 5 });
    expect(await configState(deps, `${R1}#t:g6e.2xlarge`)).toMatchObject({ state: 'pending', lastErrAt: T0, lastErr: 'RequestLimitExceeded: RequestLimitExceeded', lastErrKind: 'throttle', firstOkAt: null });
    expect(await configState(deps, `${R1}#t:g6e.4xlarge`)).toMatchObject({ state: 'active', firstOkAt: T0, lastOkAt: T0, lastErr: null });
    expect((await deps.table.getItem<Rollout>(PK_COLLECT, SK_ROLLOUT))!.lastLimitErrAt).toBeNull();
  });
  it('doubles the interval when an active configuration hits the limit', async () => {
    let limit = false;
    const { deps } = await setup(() => (limit ? awsError('MaxConfigLimitExceeded', 400) : [{ azId: 'az1', score: 7 }]));
    await runScores(deps, OPTS);
    limit = true;
    deps.clock.now = T0 + 1800;
    // nothing was collected in either region, so the run is reported as failed after its writes
    await expect(runScores(deps, OPTS)).rejects.toThrow(/no request succeeded/);
    expect(await deps.table.getItem<Rollout>(PK_COLLECT, SK_ROLLOUT)).toMatchObject({ intervalSec: 3600, lastLimitErrAt: T0 + 1800 });
    expect(await configState(deps, `${R1}#t:g6e.xlarge`)).toMatchObject({ state: 'active', lastOkAt: T0, lastErrAt: T0 + 1800, lastErrKind: 'limit' });
  });
  it('keeps the other region up to date when every request of one region fails, then reports that region', async () => {
    let failR1 = false;
    const { deps } = await setup((region) => (failR1 && region === R1 ? new Error('connect ETIMEDOUT') : [{ azId: 'az1', score: 7 }]));
    await runScores(deps, OPTS);
    failR1 = true;
    deps.clock.now = T0 + 1800;
    await expect(runScores(deps, OPTS)).rejects.toThrow(`scores: no request succeeded in ${R1} (3 failed): Error: connect ETIMEDOUT`);
    expect((await layerOf(deps, R1))!.updatedAt).toBe(T0);
    expect((await layerOf(deps, R2))!.updatedAt).toBe(T0 + 1800);
    // the states and the rollout of the run are written before it is reported as failed
    expect(await configState(deps, `${R1}#t:g6e.xlarge`)).toMatchObject({ state: 'active', lastOkAt: T0, lastErrAt: T0 + 1800, lastErrKind: 'other' });
    expect((await deps.table.getItem<Rollout>(PK_COLLECT, SK_ROLLOUT))!.lastRunAt).toBe(T0 + 1800);
  });
  it('records the failure of a region in the collect status and keeps the time of the last success', async () => {
    let failR1 = false;
    const { deps } = await setup((region) => (failR1 && region === R1 ? new Error('connect ETIMEDOUT') : [{ azId: 'az1', score: 7 }]));
    const run = () => runOnce(deps, 'scores', () => runScores(deps, OPTS));
    expect(await run()).toEqual({ failed: [] });
    failR1 = true;
    deps.clock.now = T0 + 1800;
    expect(await run()).toEqual({ failed: ['all'] });
    const status = (await deps.table.getItem<CollectStatus>(PK_COLLECT, 'scores#all'))!;
    expect(status).toMatchObject({ okAt: T0, count: 6, errAt: T0 + 1800 });
    expect(status.err).toContain(`no request succeeded in ${R1}`);
  });
  it('leaves the collect status as it is when the run is skipped for the interval', async () => {
    const { deps } = await setup(() => [{ azId: 'az1', score: 7 }]);
    const run = () => runOnce(deps, 'scores', () => runScores(deps, OPTS));
    await run();
    deps.clock.now = T0 + 600;
    expect(await run()).toEqual({ failed: [] });
    expect(await deps.table.getItem<CollectStatus>(PK_COLLECT, 'scores#all')).toMatchObject({ okAt: T0, count: 6 });
  });
  it('writes the configuration states and the rollout item', async () => {
    const { deps } = await setup(() => [{ azId: 'az1', score: 7 }]);
    await runScores(deps, OPTS);
    const states = await deps.table.queryItems<ScoreConfigState>(PK_SCORE_CONFIG);
    expect(states.length).toBe(6);
    expect(states[0]).toMatchObject({ kind: 'type', state: 'active', reason: null, firstOkAt: T0, lastOkAt: T0 });
    expect(await deps.table.getItem(PK_COLLECT, SK_ROLLOUT)).toEqual({
      intervalSec: 1800, lastRunAt: T0, lastLimitErrAt: null, newDay: '2026-12-19', newCount: 6, gpuAllActiveAt: T0, maxActive: null,
    });
  });
  it('asks for nothing before the interval has passed', async () => {
    const { deps, calls } = await setup(() => [{ azId: 'az1', score: 7 }]);
    await runScores(deps, OPTS);
    calls.length = 0;
    deps.clock.now = T0 + 600;
    expect(await runScores(deps, OPTS)).toEqual({ count: 0, skipped: true });
    expect(calls).toEqual([]);
    expect((await deps.table.getItem<Rollout>(PK_COLLECT, SK_ROLLOUT))!.lastRunAt).toBe(T0);
  });
  it('fails without asking when there is no catalog yet', async () => {
    const { deps, calls } = await setup(() => [], { withCatalog: false });
    await expect(runScores(deps, OPTS)).rejects.toThrow('scores: catalog missing');
    expect(calls).toEqual([]);
  });
});
