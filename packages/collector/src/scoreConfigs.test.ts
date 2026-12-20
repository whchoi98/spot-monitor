import type { InstanceCatalog, InstanceSpec } from '@spot-monitor/shared';
import { describe, expect, it } from 'vitest';
import { DEFAULT_SCORE_OPTS, buildScoreConfigs, classifyScoreError, nextRollout, planScoreRun, scoreOptsFromEnv } from './scoreConfigs.js';
import type { Rollout, ScoreConfig, ScoreConfigState } from './scoreConfigs.js';

const spec = (type: string, gpuMemMiB?: number): InstanceSpec => {
  const [family, size] = type.split('.') as [string, string];
  const gpu = gpuMemMiB === undefined ? null : { name: 'X', maker: 'NVIDIA', count: 1, memMiBEach: gpuMemMiB, memMiBTotal: gpuMemMiB };
  return { type, family, size, vcpu: 2, memMiB: 8192, arch: ['x86_64'], gpu };
};
/** regions: region -> types offered there; gpu: type -> total GPU memory */
const catalogOf = (regions: Record<string, string[]>, gpu: Record<string, number> = {}): InstanceCatalog => {
  const specs: Record<string, InstanceSpec> = {};
  const out: InstanceCatalog = { builtAt: 1, specs, regions: {} };
  for (const [region, types] of Object.entries(regions)) {
    out.regions[region] = { azs: { az1: `${region}a` }, offerings: Object.fromEntries(types.map((t) => [t, ['az1']])), onDemand: {} };
    for (const t of types) specs[t] = spec(t, gpu[t]);
  }
  return out;
};
const key = (c: ScoreConfig) => `${c.region}#${c.id}`;
const state = (c: ScoreConfig, over: Partial<ScoreConfigState> = {}): ScoreConfigState => ({
  kind: c.kind, types: c.types, state: 'active', reason: null, firstOkAt: 1, lastOkAt: 1, lastErrAt: null, lastErr: null, lastErrKind: null, ...over,
});
const allActive = (configs: ScoreConfig[]) => new Map(configs.map((c) => [key(c), state(c)]));
const ROLLOUT: Rollout = { intervalSec: 1800, lastRunAt: null, lastLimitErrAt: null, newDay: null, newCount: 0, gpuAllActiveAt: null, maxActive: null };
const OPTS = DEFAULT_SCORE_OPTS;
const NOW = 1797724800 + 1750; // 2026-12-20T00:29:10Z, 1750 s into a 30-minute slot

const gpuTypes = (n: number) => Array.from({ length: n }, (_, i) => `g9.${i + 2}xlarge`);
const gpuMem = (types: string[]) => Object.fromEntries(types.map((t, i) => [t, 16000 + i]));
const M7G = ['m7g.medium', 'm7g.large', 'm7g.xlarge', 'm7g.2xlarge', 'm7g.metal'];

describe('buildScoreConfigs', () => {
  it('makes one configuration per GPU type and region', () => {
    const configs = buildScoreConfigs(catalogOf({ r1: ['g6e.4xlarge'], r2: ['g6e.4xlarge'] }, { 'g6e.4xlarge': 45776 }));
    expect(configs).toEqual([
      { region: 'r1', id: 't:g6e.4xlarge', kind: 'type', types: ['g6e.4xlarge'], gpuMemMiB: 45776 },
      { region: 'r2', id: 't:g6e.4xlarge', kind: 'type', types: ['g6e.4xlarge'], gpuMemMiB: 45776 },
    ]);
  });
  it('names the three smallest sizes of a general family', () => {
    const [config] = buildScoreConfigs(catalogOf({ r1: M7G }));
    expect(config).toEqual({ region: 'r1', id: 'f:m7g', kind: 'family', types: ['m7g.medium', 'm7g.large', 'm7g.xlarge'], gpuMemMiB: 0 });
  });
  it('uses the sizes each region offers', () => {
    const configs = buildScoreConfigs(catalogOf({ r1: M7G, r2: ['m7g.2xlarge', 'm7g.large', 'm7g.xlarge'] }));
    expect(configs.find((c) => c.region === 'r2')!.types).toEqual(['m7g.large', 'm7g.xlarge', 'm7g.2xlarge']);
  });
  it('puts GPU configurations first, smaller GPU memory first, servable types before the rest', () => {
    const catalog = catalogOf({ r1: [...M7G, 'g5.xlarge', 'p5.48xlarge', 'g6e.xlarge', 'a1.medium', 'a1.large', 'a1.xlarge'] }, { 'g5.xlarge': 22888, 'p5.48xlarge': 655360, 'g6e.xlarge': 45776 });
    expect(buildScoreConfigs(catalog).map((c) => c.id)).toEqual(['t:g5.xlarge', 't:g6e.xlarge', 't:p5.48xlarge', 'f:a1', 'f:m7g']);
    expect(buildScoreConfigs(catalog, new Set(['p5.48xlarge'])).map((c) => c.id)).toEqual(['t:p5.48xlarge', 't:g5.xlarge', 't:g6e.xlarge', 'f:a1', 'f:m7g']);
  });
  it('alternates regions within one family', () => {
    const configs = buildScoreConfigs(catalogOf({ r1: [...M7G, 'a1.medium', 'a1.large', 'a1.xlarge'], r2: [...M7G, 'a1.medium', 'a1.large', 'a1.xlarge'] }));
    expect(configs.map(key)).toEqual(['r1#f:a1', 'r2#f:a1', 'r1#f:m7g', 'r2#f:m7g']);
  });
});

describe('planScoreRun', () => {
  const gpus = gpuTypes(60);
  const configs = buildScoreConfigs(catalogOf({ r1: [...gpus, ...M7G, 'c6g.large', 'c6g.xlarge'] }, gpuMem(gpus)));
  const gpuConfigs = configs.filter((c) => c.kind === 'type');
  const m7g = configs.find((c) => c.id === 'f:m7g')!;

  it('starts with the first 40 GPU configurations and no family', () => {
    const plan = planScoreRun(configs, new Map(), ROLLOUT, NOW, OPTS);
    expect(plan.run).toBe(true);
    expect(plan.request).toEqual(gpuConfigs.slice(0, 40));
    expect(plan.activate).toEqual(gpuConfigs.slice(0, 40).map(key));
  });
  it('skips a family with fewer than three sizes', () => {
    const plan = planScoreRun(configs, new Map(), ROLLOUT, NOW, OPTS);
    expect(plan.skip).toEqual([{ key: 'r1#f:c6g', reason: 'fewer-than-3-sizes' }]);
    expect(plan.request.some((c) => c.id === 'f:c6g')).toBe(false);
  });
  it('adds nothing once the daily number of new configurations is used', () => {
    const states = allActive(gpuConfigs.slice(0, 10));
    const plan = planScoreRun(configs, states, { ...ROLLOUT, newDay: '2026-12-20', newCount: 200 }, NOW, OPTS);
    expect(plan.activate).toEqual([]);
    expect(plan.request).toEqual(gpuConfigs.slice(0, 10));
    const nextDay = planScoreRun(configs, states, { ...ROLLOUT, newDay: '2026-12-19', newCount: 200 }, NOW, OPTS);
    expect(nextDay.activate.length).toBe(40);
  });
  it('adds only what is left of the daily number', () => {
    const plan = planScoreRun(configs, new Map(), { ...ROLLOUT, newDay: '2026-12-20', newCount: 190 }, NOW, OPTS);
    expect(plan.activate.length).toBe(10);
  });
  it('starts general families 24 hours after every GPU configuration became active', () => {
    const states = allActive(gpuConfigs);
    const early = planScoreRun(configs, states, { ...ROLLOUT, gpuAllActiveAt: NOW - 86399 }, NOW, OPTS);
    expect(early.activate).toEqual([]);
    const due = planScoreRun(configs, states, { ...ROLLOUT, gpuAllActiveAt: NOW - 86400 }, NOW, OPTS);
    expect(due.activate).toEqual([key(m7g)]);
    expect(due.request.length).toBe(61);
  });
  it('does not start families while a GPU configuration is still waiting', () => {
    const states = allActive(gpuConfigs.slice(0, 59));
    const plan = planScoreRun(configs, states, { ...ROLLOUT, gpuAllActiveAt: NOW - 90000 }, NOW, OPTS);
    expect(plan.activate).toEqual([key(gpuConfigs[59]!)]);
  });
  it('retries a configuration that failed for another reason after the ones not tried yet', () => {
    const states = new Map([[key(gpuConfigs[0]!), state(gpuConfigs[0]!, { state: 'pending', firstOkAt: null, lastOkAt: null, lastErrAt: 5, lastErr: 'InvalidParameterValue: x', lastErrKind: 'other' })]]);
    const plan = planScoreRun(configs, states, ROLLOUT, NOW, OPTS);
    expect(plan.activate).toEqual(gpuConfigs.slice(1, 41).map(key));
  });
  it('retries a GPU configuration that failed for another reason before any general family', () => {
    const failed = gpuConfigs[0]!;
    const states = allActive(gpuConfigs.slice(1));
    states.set(key(failed), state(failed, { state: 'pending', firstOkAt: null, lastOkAt: null, lastErrAt: 5, lastErr: 'InternalError: x', lastErrKind: 'other' }));
    const plan = planScoreRun(configs, states, { ...ROLLOUT, gpuAllActiveAt: NOW - 86400 }, NOW, OPTS);
    expect(plan.activate).toEqual([key(failed), key(m7g)]);
  });
  it('retries a configuration whose request was invalid after everything else, and counts it as settled', () => {
    const invalid = gpuConfigs[0]!;
    const states = allActive(gpuConfigs.slice(1));
    states.set(key(invalid), state(invalid, { state: 'pending', firstOkAt: null, lastOkAt: null, lastErrAt: 5, lastErr: 'InvalidParameterValue: x', lastErrKind: 'invalid' }));
    const plan = planScoreRun(configs, states, { ...ROLLOUT, gpuAllActiveAt: NOW - 86400 }, NOW, OPTS);
    expect(plan.activate).toEqual([key(m7g), key(invalid)]);
  });
  it('adds nothing for 24 hours after a limit error', () => {
    const states = allActive(gpuConfigs.slice(0, 10));
    expect(planScoreRun(configs, states, { ...ROLLOUT, lastLimitErrAt: NOW - 3600 }, NOW, OPTS).activate).toEqual([]);
    expect(planScoreRun(configs, states, { ...ROLLOUT, lastLimitErrAt: NOW - 86400 }, NOW, OPTS).activate.length).toBe(40);
  });
  it('does not run again within the interval', () => {
    expect(planScoreRun(configs, new Map(), { ...ROLLOUT, lastRunAt: NOW - 1700 }, NOW, OPTS)).toEqual({ run: false, request: [], activate: [], skip: [] });
    expect(planScoreRun(configs, new Map(), { ...ROLLOUT, lastRunAt: NOW - 1800 }, NOW, OPTS).run).toBe(true);
    expect(planScoreRun(configs, new Map(), { ...ROLLOUT, intervalSec: 3600, lastRunAt: NOW - 1800 }, NOW, OPTS).run).toBe(false);
    expect(planScoreRun(configs, new Map(), { ...ROLLOUT, intervalSec: 3600, lastRunAt: NOW - 3600 }, NOW, OPTS).run).toBe(true);
  });
  it('runs in the next 30-minute slot even when the previous run started late', () => {
    const slot = 1797724800 + 1800;
    // previous run started 390 s into its slot, this one 305 s into the next: 1715 s apart
    expect(planScoreRun(configs, new Map(), { ...ROLLOUT, lastRunAt: slot - 1800 + 390 }, slot + 305, OPTS).run).toBe(true);
  });
  it('drops the lowest-priority active configurations beyond maxActive', () => {
    const many = gpuTypes(235);
    const big = buildScoreConfigs(catalogOf({ r1: many }, gpuMem(many)));
    const plan = planScoreRun(big, allActive(big), { ...ROLLOUT, maxActive: 100 }, NOW, OPTS);
    expect(plan.skip).toEqual(big.slice(100).map((c) => ({ key: key(c), reason: 'limit' })));
    expect(plan.request).toEqual(big.slice(0, 100));
    expect(plan.activate).toEqual([]);
  });
  it('leaves a configuration that was skipped for the limit out of the request', () => {
    const states = allActive(gpuConfigs);
    states.set(key(gpuConfigs[59]!), state(gpuConfigs[59]!, { state: 'skipped', reason: 'limit' }));
    const plan = planScoreRun(configs, states, { ...ROLLOUT, maxActive: 59 }, NOW, OPTS);
    expect(plan.request).toEqual(gpuConfigs.slice(0, 59));
    expect(plan.skip).toEqual([{ key: 'r1#f:c6g', reason: 'fewer-than-3-sizes' }]);
  });
});

describe('classifyScoreError', () => {
  const err = (name: string, status: number, message = '') => ({ name, message, $metadata: { httpStatusCode: status } });
  it('treats request rate errors as throttling', () => {
    expect(classifyScoreError(err('RequestLimitExceeded', 503))).toBe('throttle');
    expect(classifyScoreError(err('Throttling', 400))).toBe('throttle');
    expect(classifyScoreError(err('ThrottlingException', 400))).toBe('throttle');
  });
  it('treats a client error that names a limit as the configuration limit', () => {
    expect(classifyScoreError(err('MaxConfigLimitExceeded', 400))).toBe('limit');
    expect(classifyScoreError(err('InvalidParameterValue', 400, 'You have exceeded the number of configurations'))).toBe('limit');
  });
  it('treats a client error about the request itself as invalid', () => {
    expect(classifyScoreError(err('InvalidParameterValue', 400, 'bad type'))).toBe('invalid');
    expect(classifyScoreError(err('UnsupportedOperation', 400))).toBe('invalid');
  });
  it('treats server, network and permission errors as another error, to be tried again', () => {
    expect(classifyScoreError(err('InternalError', 500, 'limit'))).toBe('other');
    expect(classifyScoreError(new Error('socket hang up'))).toBe('other');
    expect(classifyScoreError(err('UnauthorizedOperation', 403))).toBe('other');
    expect(classifyScoreError(err('RequestExpired', 400))).toBe('other');
    expect(classifyScoreError(err('AuthFailure', 401))).toBe('other');
  });
});

describe('nextRollout', () => {
  const outcome = { now: NOW, limitOnNew: false, limitOnUsed: false, okCount: 40, activated: 0, allGpuActive: false };
  it('records the run time and counts new configurations per UTC day', () => {
    const first = nextRollout(ROLLOUT, { ...outcome, activated: 40 }, OPTS);
    expect(first).toMatchObject({ lastRunAt: NOW, newDay: '2026-12-20', newCount: 40 });
    expect(nextRollout(first, { ...outcome, activated: 5 }, OPTS).newCount).toBe(45);
    expect(nextRollout({ ...first, newDay: '2026-12-19' }, { ...outcome, activated: 5 }, OPTS).newCount).toBe(5);
  });
  it('records a limit error on a new configuration without changing the interval', () => {
    expect(nextRollout(ROLLOUT, { ...outcome, limitOnNew: true }, OPTS)).toMatchObject({ lastLimitErrAt: NOW, intervalSec: 1800, maxActive: null });
  });
  it('doubles the interval on a limit error for a used configuration', () => {
    expect(nextRollout(ROLLOUT, { ...outcome, limitOnUsed: true }, OPTS)).toMatchObject({ lastLimitErrAt: NOW, intervalSec: 3600, maxActive: null });
    expect(nextRollout({ ...ROLLOUT, intervalSec: 14400 }, { ...outcome, limitOnUsed: true }, OPTS).intervalSec).toBe(21600);
  });
  it('records maxActive when the interval is already at its maximum', () => {
    expect(nextRollout({ ...ROLLOUT, intervalSec: 21600 }, { ...outcome, limitOnUsed: true, okCount: 87 }, OPTS)).toMatchObject({ intervalSec: 21600, maxActive: 87 });
  });
  it('halves the interval after 24 hours without a limit error, never below the base', () => {
    expect(nextRollout({ ...ROLLOUT, intervalSec: 7200, lastLimitErrAt: NOW - 86400 }, outcome, OPTS).intervalSec).toBe(3600);
    expect(nextRollout({ ...ROLLOUT, intervalSec: 7200, lastLimitErrAt: NOW - 86399 }, outcome, OPTS).intervalSec).toBe(7200);
    expect(nextRollout({ ...ROLLOUT, intervalSec: 2700, lastLimitErrAt: NOW - 90000 }, outcome, OPTS).intervalSec).toBe(1800);
    expect(nextRollout(ROLLOUT, outcome, OPTS).intervalSec).toBe(1800);
  });
  it('remembers when every GPU configuration first became active', () => {
    expect(nextRollout(ROLLOUT, { ...outcome, allGpuActive: true }, OPTS).gpuAllActiveAt).toBe(NOW);
    expect(nextRollout({ ...ROLLOUT, gpuAllActiveAt: 5 }, { ...outcome, allGpuActive: true }, OPTS).gpuAllActiveAt).toBe(5);
    expect(nextRollout(ROLLOUT, outcome, OPTS).gpuAllActiveAt).toBeNull();
  });
});

describe('scoreOptsFromEnv', () => {
  it('uses the defaults and reads overrides', () => {
    expect(DEFAULT_SCORE_OPTS).toEqual({ newPerRun: 40, newPerDay: 200, gateSec: 86400, baseIntervalSec: 1800, maxIntervalSec: 21600, spacingMs: 300 });
    expect(scoreOptsFromEnv({})).toEqual(DEFAULT_SCORE_OPTS);
    expect(scoreOptsFromEnv({ SCORE_NEW_PER_RUN: '10', SCORE_NEW_PER_DAY: 'abc' })).toMatchObject({ newPerRun: 10, newPerDay: 200 });
  });
});
