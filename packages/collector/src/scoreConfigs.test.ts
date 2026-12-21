import type { InstanceCatalog, InstanceSpec } from '@spot-monitor/shared';
import { describe, expect, it } from 'vitest';
import { DEFAULT_SCORE_OPTS, buildScoreConfigs, classifyScoreError, nextRollout, planScoreRun, requestId, scoreOptsFromEnv } from './scoreConfigs.js';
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
  kind: c.kind, types: c.types, state: 'active', reason: null, firstOkAt: 1, lastOkAt: 1, lastErrAt: null, lastErr: null, lastErrKind: null,
  req: requestId(c.types, [c.region]), ...over,
});
/** every configuration collected with a request that named its region alone */
const allActive = (configs: ScoreConfig[]) => new Map(configs.map((c) => [key(c), state(c)]));
/** every configuration collected with the request of its bundle: all regions that share its id and types */
const allUsed = (configs: ScoreConfig[]) =>
  new Map(configs.map((c) => {
    const regions = configs.filter((o) => o.id === c.id && o.types.join() === c.types.join()).map((o) => o.region);
    return [key(c), state(c, { req: requestId(c.types, regions) })];
  }));
const ROLLOUT: Rollout = { intervalSec: 1800, lastRunAt: null, lastLimitErrAt: null, newDay: null, newCount: 0, gpuAllActiveAt: null, maxActive: null };
const HOME = 'ap-northeast-2';
/** one endpoint, the home region: the pacing tests below are about one endpoint's limit */
const OPTS = { ...DEFAULT_SCORE_OPTS, endpoints: [HOME] };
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
  it('adds general families as soon as every GPU configuration is collected', () => {
    const plan = planScoreRun(configs, allActive(gpuConfigs), ROLLOUT, NOW, OPTS);
    expect(plan.activate).toEqual([key(m7g)]);
    expect(plan.request.length).toBe(61);
  });
  it('adds a waiting GPU configuration before a general family in the same run', () => {
    const plan = planScoreRun(configs, allActive(gpuConfigs.slice(0, 59)), ROLLOUT, NOW, OPTS);
    expect(plan.activate).toEqual([key(gpuConfigs[59]!), key(m7g)]);
  });
  it('gives no new configuration to a general family while GPU configurations use them all', () => {
    const plan = planScoreRun(configs, new Map(), ROLLOUT, NOW, { ...OPTS, newPerRun: 60 });
    expect(plan.activate).toEqual(gpuConfigs.map(key));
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
  it('adds nothing after a limit error until the first 30-minute slot that begins 24 hours after the slot of the error ended', () => {
    const states = allActive(gpuConfigs.slice(0, 10));
    const added = (lastLimitErrAt: number) => planScoreRun(configs, states, { ...ROLLOUT, lastLimitErrAt }, NOW, OPTS).activate.length;
    expect(added(NOW - 3600)).toBe(0);
    // 24 hours on, in the slot of the same time of day: the requests of that run were first used some seconds after it began
    expect(added(NOW - 86400)).toBe(0);
    expect(added(NOW - 86400 - 1700)).toBe(0);
    expect(added(NOW - 86400 - 1800)).toBe(40);
  });
  it('does not run again within the interval', () => {
    expect(planScoreRun(configs, new Map(), { ...ROLLOUT, lastRunAt: NOW - 1700 }, NOW, OPTS)).toEqual({ run: false, request: [], activate: [], skip: [], bundles: [], open: [], stale: [] });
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

describe('planScoreRun: generations', () => {
  const types = ['g4dn.xlarge', 'g5.xlarge', 'p4d.24xlarge', 'gr6.4xlarge', 'm5.large', 'm5.xlarge', 'm5.2xlarge', ...M7G];
  const configs = buildScoreConfigs(catalogOf({ r1: types }, { 'g4dn.xlarge': 15360, 'g5.xlarge': 22888, 'gr6.4xlarge': 22889, 'p4d.24xlarge': 320000 }));

  it('skips G types up to generation 4 and general families up to generation 5, and keeps a P type of generation 4', () => {
    const plan = planScoreRun(configs, new Map(), ROLLOUT, NOW, OPTS);
    expect(plan.skip).toEqual([
      { key: 'r1#t:g4dn.xlarge', reason: 'old-generation' },
      { key: 'r1#f:m5', reason: 'old-generation' },
    ]);
    expect(plan.request.map((c) => c.id)).toEqual(['t:g5.xlarge', 't:gr6.4xlarge', 't:p4d.24xlarge', 'f:m7g']);
  });
  it('keeps names with a hyphen and a family whose generation cannot be read', () => {
    const odd = ['p6-b200.48xlarge', 'c7i-flex.large', 'c7i-flex.xlarge', 'c7i-flex.2xlarge', 'u-6tb1.56xlarge', 'u-6tb1.112xlarge', 'u-6tb1.224xlarge'];
    const plan = planScoreRun(buildScoreConfigs(catalogOf({ r1: odd }, { 'p6-b200.48xlarge': 1440000 })), new Map(), ROLLOUT, NOW, OPTS);
    expect(plan.skip).toEqual([]);
    expect(plan.request.map((c) => c.id).sort()).toEqual(['f:c7i-flex', 'f:u-6tb1', 't:p6-b200.48xlarge']);
  });
  it('stops asking for an old generation that was collected before', () => {
    const old = configs.find((c) => c.id === 't:g4dn.xlarge')!;
    const plan = planScoreRun(configs, new Map([[key(old), state(old)]]), ROLLOUT, NOW, OPTS);
    expect(plan.skip[0]).toEqual({ key: 'r1#t:g4dn.xlarge', reason: 'old-generation' });
    expect(plan.request.some((c) => c.id === 't:g4dn.xlarge')).toBe(false);
  });
  it('asks for a configuration whose stored reason to skip it no longer holds', () => {
    // the family had two sizes when it was skipped; a generation rule can change the same way
    const m7g = configs.find((c) => c.id === 'f:m7g')!;
    const g5 = configs.find((c) => c.id === 't:g5.xlarge')!;
    const states = new Map([
      [key(m7g), state(m7g, { state: 'skipped', reason: 'fewer-than-3-sizes', firstOkAt: null, lastOkAt: null, req: null })],
      [key(g5), state(g5, { state: 'skipped', reason: 'old-generation', firstOkAt: null, lastOkAt: null, req: null })],
    ]);
    const plan = planScoreRun(configs, states, ROLLOUT, NOW, OPTS);
    expect(plan.activate).toEqual(['r1#t:g5.xlarge', 'r1#t:gr6.4xlarge', 'r1#t:p4d.24xlarge', 'r1#f:m7g']);
    // their state must stop saying "skipped" with the old reason, whether or not this run has room for them
    expect(plan.stale).toEqual(['r1#t:g5.xlarge', 'r1#f:m7g']);
    expect(planScoreRun(configs, states, ROLLOUT, NOW, { ...OPTS, newPerRun: 0 }).stale).toEqual(['r1#t:g5.xlarge', 'r1#f:m7g']);
  });
  it('does not report an old generation again once its state says so', () => {
    const old = configs.find((c) => c.id === 'f:m5')!;
    const plan = planScoreRun(configs, new Map([[key(old), state(old, { state: 'skipped', reason: 'old-generation' })]]), ROLLOUT, NOW, OPTS);
    expect(plan.skip.map((s) => s.key)).toEqual(['r1#t:g4dn.xlarge']);
  });
});

describe('planScoreRun: one request for every region of a type or family', () => {
  const configs = buildScoreConfigs(
    catalogOf({ r1: ['g9.2xlarge', 'g9.4xlarge', ...M7G], r2: ['g9.2xlarge', ...M7G], r3: ['g9.4xlarge'] }, { 'g9.2xlarge': 16000, 'g9.4xlarge': 16001 }),
  );
  const small = configs.filter((c) => c.id === 't:g9.2xlarge');

  it('names the request by its types and its sorted regions', () => {
    expect(requestId(['m7g.medium', 'm7g.large'], ['r2', 'r1'])).toBe('m7g.medium,m7g.large@r1,r2');
  });
  it('asks for a type in two regions with one request that uses one new configuration', () => {
    const plan = planScoreRun(configs, new Map(), ROLLOUT, NOW, { ...OPTS, newPerRun: 1 });
    expect(plan.activate).toEqual(['r1#t:g9.2xlarge', 'r2#t:g9.2xlarge']);
    expect(plan.request).toEqual(small);
    expect(plan.bundles).toEqual([
      { id: 't:g9.2xlarge', kind: 'type', types: ['g9.2xlarge'], regions: ['r1', 'r2'], req: 'g9.2xlarge@r1,r2', keys: ['r1#t:g9.2xlarge', 'r2#t:g9.2xlarge'], fresh: true, via: null },
    ]);
  });
  it('gives what is left of the new configurations to general families in the same run', () => {
    const plan = planScoreRun(configs, new Map(), ROLLOUT, NOW, { ...OPTS, newPerRun: 3 });
    expect(plan.bundles.map((b) => b.id)).toEqual(['t:g9.2xlarge', 't:g9.4xlarge', 'f:m7g']);
    expect(plan.bundles[1]).toMatchObject({ regions: ['r1', 'r3'], fresh: true });
    expect(plan.bundles[2]).toMatchObject({ regions: ['r1', 'r2'], req: 'm7g.medium,m7g.large,m7g.xlarge@r1,r2', fresh: true });
  });
  it('keeps a family whose sizes differ between regions in separate requests', () => {
    const differing = buildScoreConfigs(catalogOf({ r1: M7G, r2: ['m7g.2xlarge', 'm7g.large', 'm7g.xlarge'] }));
    const plan = planScoreRun(differing, new Map(), ROLLOUT, NOW, OPTS);
    expect(plan.bundles.map((b) => b.req)).toEqual(['m7g.medium,m7g.large,m7g.xlarge@r1', 'm7g.large,m7g.xlarge,m7g.2xlarge@r2']);
  });
  it('asks again for a used request without counting it as new', () => {
    const plan = planScoreRun(configs, allUsed(small), { ...ROLLOUT, lastLimitErrAt: NOW - 60 }, NOW, OPTS);
    expect(plan.activate).toEqual([]);
    expect(plan.bundles).toEqual([expect.objectContaining({ id: 't:g9.2xlarge', regions: ['r1', 'r2'], fresh: false })]);
    expect(plan.stale).toEqual([]);
  });
  it('treats a collected configuration as waiting when its request named other regions', () => {
    // r2 began to offer the type after the request for r1 alone was used
    const states = new Map([[key(small[0]!), state(small[0]!)]]);
    const plan = planScoreRun(configs, states, ROLLOUT, NOW, { ...OPTS, newPerRun: 1 });
    expect(plan.activate).toEqual(['r1#t:g9.2xlarge', 'r2#t:g9.2xlarge']);
    expect(plan.bundles).toEqual([expect.objectContaining({ id: 't:g9.2xlarge', fresh: true })]);
    expect(plan.stale).toEqual(['r1#t:g9.2xlarge']);
    // without a new configuration to spend, the outdated request is not sent either, and its score is still named as outdated
    const held = planScoreRun(configs, states, { ...ROLLOUT, lastLimitErrAt: NOW - 60 }, NOW, OPTS);
    expect(held.bundles).toEqual([]);
    expect(held.stale).toEqual(['r1#t:g9.2xlarge']);
  });
  it('treats a state without a request name as waiting', () => {
    const states = new Map(small.map((c) => [key(c), state(c, { req: undefined })]));
    expect(planScoreRun(configs, states, ROLLOUT, NOW, { ...OPTS, newPerRun: 1 }).activate).toEqual(['r1#t:g9.2xlarge', 'r2#t:g9.2xlarge']);
  });
  it('counts maxActive in requests and drops a whole request beyond it', () => {
    const plan = planScoreRun(configs, allUsed(configs), { ...ROLLOUT, maxActive: 2 }, NOW, OPTS);
    expect(plan.bundles.map((b) => b.id)).toEqual(['t:g9.2xlarge', 't:g9.4xlarge']);
    expect(plan.skip).toEqual([{ key: 'r1#f:m7g', reason: 'limit' }, { key: 'r2#f:m7g', reason: 'limit' }]);
    expect(plan.request.length).toBe(4);
  });
});

describe('planScoreRun: the endpoint a request goes to', () => {
  const EAST = 'us-east-1';
  const types = gpuTypes(3);
  const configs = buildScoreConfigs(catalogOf({ [EAST]: types }, gpuMem(types)));
  const opts = { ...OPTS, endpoints: [HOME, EAST] };
  const limited = (limitAt: Record<string, number>): Rollout => ({ ...ROLLOUT, lastLimitErrAt: Math.max(...Object.values(limitAt)), limitAt });

  it('adds new requests while another endpoint is open after a limit error at one', () => {
    const plan = planScoreRun(configs, new Map(), limited({ [HOME]: NOW - 100 }), NOW, opts);
    expect(plan.open).toEqual([EAST]);
    expect(plan.bundles.filter((b) => b.fresh)).toHaveLength(3);
  });
  it('reads a rollout item without endpoint times as a limit error at the home endpoint', () => {
    expect(planScoreRun(configs, new Map(), { ...ROLLOUT, lastLimitErrAt: NOW - 100 }, NOW, opts).open).toEqual([EAST]);
  });
  it('adds nothing while every endpoint is within 24 hours of its limit error', () => {
    const plan = planScoreRun(configs, new Map(), limited({ [HOME]: NOW - 100, [EAST]: NOW - 86399 }), NOW, opts);
    expect(plan.open).toEqual([]);
    expect(plan.bundles).toEqual([]);
  });
  it('opens an endpoint again one 30-minute slot after the 24 hours since its limit error', () => {
    expect(planScoreRun(configs, new Map(), limited({ [HOME]: NOW - 86400, [EAST]: NOW - 100 }), NOW, opts).open).toEqual([]);
    expect(planScoreRun(configs, new Map(), limited({ [HOME]: NOW - 86400 - 1800, [EAST]: NOW - 100 }), NOW, opts).open).toEqual([HOME]);
  });
  it('sends a used request back to the endpoint that answered it, the home endpoint when the state names none', () => {
    const states = allUsed(configs);
    states.set(key(configs[1]!), state(configs[1]!, { via: EAST }));
    const plan = planScoreRun(configs, states, ROLLOUT, NOW, opts);
    expect(plan.bundles.map((b) => [b.fresh, b.via])).toEqual([[false, HOME], [false, EAST], [false, HOME]]);
  });
  it('treats a request as new when the configurations of its regions were answered by different endpoints', () => {
    const both = buildScoreConfigs(catalogOf({ r1: types.slice(0, 1), r2: types.slice(0, 1) }, gpuMem(types)));
    const states = allUsed(both);
    expect(planScoreRun(both, states, ROLLOUT, NOW, opts).bundles.map((b) => [b.fresh, b.via])).toEqual([[false, HOME]]);
    states.set(key(both[1]!), { ...states.get(key(both[1]!))!, via: EAST });
    expect(planScoreRun(both, states, ROLLOUT, NOW, opts).bundles.map((b) => [b.fresh, b.via])).toEqual([[true, null]]);
  });
  it('gives a new request no endpoint before the run', () => {
    expect(planScoreRun(configs, new Map(), ROLLOUT, NOW, opts).bundles.map((b) => b.via)).toEqual([null, null, null]);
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
  const outcome = { now: NOW, limitOnNew: false, limitOnUsed: false, okCount: 40, activated: 0, allGpuActive: false, limited: [] as string[] };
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
  it('records the time of a limit error for each endpoint that refused, and keeps the others', () => {
    const next = nextRollout({ ...ROLLOUT, limitAt: { a: 5 } }, { ...outcome, limitOnNew: true, limited: ['b'] }, OPTS);
    expect(next.limitAt).toEqual({ a: 5, b: NOW });
    expect(next.lastLimitErrAt).toBe(NOW);
  });
  it('writes the endpoint times of an item that had only the time of its last limit error', () => {
    expect(nextRollout({ ...ROLLOUT, lastLimitErrAt: 7 }, outcome, OPTS).limitAt).toEqual({ [HOME]: 7 });
    expect(nextRollout(ROLLOUT, outcome, OPTS).limitAt).toEqual({});
  });
  it('remembers when every GPU configuration first became active', () => {
    expect(nextRollout(ROLLOUT, { ...outcome, allGpuActive: true }, OPTS).gpuAllActiveAt).toBe(NOW);
    expect(nextRollout({ ...ROLLOUT, gpuAllActiveAt: 5 }, { ...outcome, allGpuActive: true }, OPTS).gpuAllActiveAt).toBe(5);
    expect(nextRollout(ROLLOUT, outcome, OPTS).gpuAllActiveAt).toBeNull();
  });
});

describe('scoreOptsFromEnv', () => {
  it('uses the defaults and reads overrides', () => {
    expect(DEFAULT_SCORE_OPTS).toEqual({
      newPerRun: 40, newPerDay: 200, gateSec: 86400, baseIntervalSec: 1800, maxIntervalSec: 21600, spacingMs: 300,
      endpoints: ['us-east-1', 'us-west-2', 'ap-northeast-1', 'ap-northeast-2'],
    });
    expect(scoreOptsFromEnv({})).toEqual(DEFAULT_SCORE_OPTS);
    expect(scoreOptsFromEnv({ SCORE_NEW_PER_RUN: '10', SCORE_NEW_PER_DAY: 'abc' })).toMatchObject({ newPerRun: 10, newPerDay: 200 });
  });
  it('reads the endpoints from a comma-separated list and keeps the default when the list names no region', () => {
    expect(scoreOptsFromEnv({ SCORE_ENDPOINTS: 'us-east-1, eu-west-1,,us-east-1' }).endpoints).toEqual(['us-east-1', 'eu-west-1']);
    expect(scoreOptsFromEnv({ SCORE_ENDPOINTS: ' , x' }).endpoints).toEqual(DEFAULT_SCORE_OPTS.endpoints);
  });
});
