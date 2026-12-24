import { createLimits, explanationHistory, fixedExplainer, readExplanation, writeExplanation } from '@spot-monitor/forecast';
import type { ExplainInput, ExplainResult, Explainer } from '@spot-monitor/forecast';
import { GRID_SEC, PATH_STEPS, REGION_SCORE_KEY, configKey, dayKey, gridEnd, pairKey, priceSeriesId, scoreSeriesId } from '@spot-monitor/shared';
import type { AccuracyFile, EvalDay, InstanceCatalog, InstanceSpec, RegionForecast, RegionSnapshot, SeriesPoint } from '@spot-monitor/shared';
import {
  FORECAST_ACCURACY_KEY, FORECAST_BACKTEST_KEY, INSTANCE_CATALOG_KEY, PK_COLLECT, collectSk, forecastEvalKey, forecastHistoryKey, forecastLatestKey,
  priceSeriesPk, readJsonGz, scoreSeriesPk, snapshotKey, writeJsonGz,
} from '@spot-monitor/store';
import { describe, expect, it } from 'vitest';
import { EngineError } from '../forecast/engine.js';
import type { EngineSeries, ForecastEngine } from '../forecast/engine.js';
import type { ForecastConfig } from '../forecastConfig.js';
import { runOnce } from '../runJob.js';
import type { CollectStatus } from '../runJob.js';
import { fakeDeps, fakeEngine } from '../testing/fakes.js';
import type { FakeDeps } from '../testing/fakes.js';
import { runForecast } from './forecast.js';

const HOUR = 3600;
const DAY = 86_400;
const NOW = Date.UTC(2026, 11, 21, 10, 25, 0) / 1000;
const ASOF = gridEnd(NOW);
const R1 = 'ap-northeast-2';
const R2 = 'us-east-1';
const CONFIG: ForecastConfig = { chunk: 16, generalGroups: 1, explain: [{ type: 'g6.xlarge', region: R1 }, { type: 'g6e.xlarge', region: R2 }] };

const spec = (type: string, gpu: boolean): InstanceSpec => ({
  type, family: type.split('.')[0]!, size: type.split('.')[1]!, vcpu: 4, memMiB: 16_384, arch: ['x86_64'],
  gpu: gpu ? { name: 'L4', maker: 'NVIDIA', count: 1, memMiBEach: 23_034, memMiBTotal: 23_034 } : null,
});

interface TypeSeed {
  type: string;
  gpu?: boolean;
  od?: number | null;
  /** AZ letter -> the Spot price now, or null for an AZ without a price */
  azs: Record<string, number | null>;
  config?: string;
}
interface RegionSeed {
  types: TypeSeed[];
  /** score configuration id -> kind */
  configs?: Record<string, 'type' | 'family'>;
}
type World = Record<string, RegionSeed>;

const WORLD: World = {
  [R1]: {
    types: [
      { type: 'g6.xlarge', gpu: true, od: 0.9896, azs: { a: 0.31, b: 0.33, c: null }, config: 't:g6.xlarge' },
      { type: 'm7g.large', od: 0.5, azs: { a: 0.49 }, config: 'f:m7g' },
      { type: 'c7i.xlarge', od: 0.2, azs: { a: 0.07 } },
    ],
    configs: { 't:g6.xlarge': 'type', 'f:m7g': 'family' },
  },
  [R2]: {
    types: [
      { type: 'g6e.xlarge', gpu: true, od: 1.861, azs: { a: 0.62, b: 0.64 }, config: 't:g6e.xlarge' },
      { type: 'm7g.large', od: 0.0816, azs: { a: 0.03 } },
    ],
    configs: { 't:g6e.xlarge': 'type' },
  },
};

function snapshotOf(region: string, seed: RegionSeed, builtAt: number): RegionSnapshot {
  return {
    region, builtAt, pricesAt: builtAt, scoresAt: builtAt, advisorAt: builtAt, catalogAt: 1,
    scoreConfigs: Object.fromEntries(Object.entries(seed.configs ?? {}).map(([id, kind]) => [id, { kind, types: [], state: 'active' as const, reason: null }])),
    types: seed.types.map((t) => ({
      type: t.type, od: t.od ?? null, interruption: 1 as const, scoreConfigId: t.config ?? null, score: null, scoreAt: null,
      azs: Object.entries(t.azs).map(([letter, spot]) => ({ az: `${region}${letter}`, azId: `${region}-az-${letter}`, spot, spotAt: spot == null ? null : builtAt, score: null, scoreAt: null })),
    })),
  } as RegionSnapshot;
}

async function addPoints(deps: FakeDeps, pk: string, points: SeriesPoint[]): Promise<void> {
  const byDay = new Map<string, SeriesPoint[]>();
  for (const p of points) byDay.set(dayKey(p[0]), [...(byDay.get(dayKey(p[0])) ?? []), p]);
  for (const [day, list] of byDay) await deps.table.appendPoints(pk, day, list);
}
const addPrice = (deps: FakeDeps, region: string, type: string, letter: string, points: SeriesPoint[]) =>
  addPoints(deps, priceSeriesPk(region, type, `${region}${letter}`), points);
const addScore = (deps: FakeDeps, region: string, configId: string, points: SeriesPoint[]) => addPoints(deps, scoreSeriesPk(region, configId, REGION_SCORE_KEY), points);

/**
 * Writes the catalog and the snapshots of a world, and gives every AZ with a price a history of
 * `days` days: 5 percent under its price now until three days ago, then the price now. A score
 * configuration gets 7 since `days` days ago (10 for a family). With 0 days no history is written.
 */
async function seed(deps: FakeDeps, world: World = WORLD, o: { days?: number; at?: number; snapshots?: string[] } = {}): Promise<void> {
  const at = o.at ?? ASOF;
  const days = o.days ?? 10;
  const specs = Object.fromEntries(Object.values(world).flatMap((r) => r.types.map((t) => [t.type, spec(t.type, t.gpu ?? false)])));
  const catalog: InstanceCatalog = { builtAt: 1, specs, regions: Object.fromEntries(Object.keys(world).map((r) => [r, { azs: {}, offerings: {}, onDemand: {} }])) };
  await writeJsonGz(deps.objects, INSTANCE_CATALOG_KEY, catalog);
  for (const [region, regionSeed] of Object.entries(world)) {
    if (!o.snapshots || o.snapshots.includes(region)) await writeJsonGz(deps.objects, snapshotKey(region), snapshotOf(region, regionSeed, at));
    if (days === 0) continue;
    for (const t of regionSeed.types) {
      for (const [letter, spot] of Object.entries(t.azs)) {
        if (spot != null) await addPrice(deps, region, t.type, letter, [[at - days * DAY, Math.round(spot * 0.95 * 1e4) / 1e4], [at - 3 * DAY, spot]]);
      }
    }
    for (const [id, kind] of Object.entries(regionSeed.configs ?? {})) await addScore(deps, region, id, [[at - days * DAY, kind === 'family' ? 10 : 7]]);
  }
}

function setup(o: { engine?: ForecastEngine; explainer?: Explainer; explainPerDay?: number; now?: number; regions?: string[] } = {}) {
  const engine = o.engine ?? fakeEngine();
  const explained: ExplainInput[] = [];
  const fixed = fixedExplainer();
  const explainer: Explainer = o.explainer ?? {
    explain: (input) => {
      explained.push(input);
      return fixed.explain(input);
    },
  };
  const deps = fakeDeps({ regions: o.regions ?? [R1, R2], now: o.now ?? NOW, engine, explainer, ...(o.explainPerDay === undefined ? {} : { explainPerDay: o.explainPerDay }) });
  return { deps, engine: engine as ForecastEngine & { calls: EngineSeries[][] }, explained };
}
const latest = (deps: FakeDeps, region: string) => readJsonGz<RegionForecast>(deps.objects, forecastLatestKey(region));
const bytesOf = async (deps: FakeDeps, key: string): Promise<string | null> => {
  const res = await deps.objects.get(key);
  return res.status === 'ok' ? res.body.toString('base64') : null;
};
const sentIds = (engine: { calls: EngineSeries[][] }): string[] => engine.calls.flat().map((s) => s.id);
/** the last time of a series that was sent */
const endOf = (s: EngineSeries): number => s.start + (s.values.length - 1) * GRID_SEC;
const p = (region: string, type: string, letter: string): string => priceSeriesId(region, type, `${region}${letter}`);

describe('runForecast: one run', () => {
  it('writes one object per region with the forecast time, the model and the series of the snapshot', async () => {
    const { deps, engine } = setup();
    await seed(deps);
    const result = await runForecast(deps, { config: CONFIG });
    const one = (await latest(deps, R1))!;
    const two = (await latest(deps, R2))!;
    expect([one.region, one.generatedAt, one.model]).toEqual([R1, ASOF, 'chronos-3-base@test']);
    expect([two.region, two.generatedAt, two.model]).toEqual([R2, ASOF, 'chronos-3-base@test']);
    // only the AZs with a price now
    expect(Object.fromEntries(Object.entries(one.prices).map(([type, azs]) => [type, Object.keys(azs).sort()]))).toEqual({
      'c7i.xlarge': [`${R1}a`], 'g6.xlarge': [`${R1}a`, `${R1}b`], 'm7g.large': [`${R1}a`],
    });
    expect(Object.keys(one.scores).sort()).toEqual(['f:m7g', 't:g6.xlarge']);
    expect(Object.keys(two.scores)).toEqual(['t:g6e.xlarge']);
    expect(one.skipped).toEqual({});
    const a = one.prices['g6.xlarge']![`${R1}a`]!;
    expect(a.last).toBe(0.31);
    expect(a.days).toBe(10);
    expect(a.at).toBeUndefined();
    expect(a.q).toHaveLength(PATH_STEPS.length);
    expect(a.q[0]).toEqual([0.2945, 0.31, 0.3348]);
    // 4 + 3 price series and 2 + 1 score series
    expect(result).toEqual({ count: 10 });
    // every series of the forecast ends at the forecast time and no value is missing
    const sent = engine.calls.flat();
    expect(sent.filter((s) => endOf(s) === ASOF)).toHaveLength(10);
    expect(sent.every((s) => s.values.every((v) => Number.isFinite(v)))).toBe(true);
    expect(sent.find((s) => s.id === p(R1, 'g6.xlarge', 'a'))!.values).toHaveLength(241);
  });
  it('keeps a price within 0 and the On-Demand price, and a score within 1 and 10', async () => {
    const { deps } = setup();
    await seed(deps);
    await runForecast(deps, { config: CONFIG });
    const one = (await latest(deps, R1))!;
    // 0.49 x 1.08 is over the On-Demand price of 0.5
    expect(one.prices['m7g.large']![`${R1}a`]!.q.every((row) => row[0] === 0.4655 && row[1] === 0.49 && row[2] === 0.5)).toBe(true);
    // 10 x 1.08 is over the highest score
    expect(one.scores['f:m7g']!.q.every((row) => row[0] === 9.5 && row[1] === 10 && row[2] === 10)).toBe(true);
    expect(one.scores['t:g6.xlarge']!.q[0]).toEqual([6.65, 7, 7.56]);
  });
  it('sends the prices of a region and its scores in requests of their own, a region after the other', async () => {
    const { deps, engine } = setup();
    await seed(deps);
    await runForecast(deps, { config: { ...CONFIG, chunk: 3 } });
    const kinds = engine.calls.filter((call) => call.every((s) => endOf(s) === ASOF)).map((call) => [...new Set(call.map((s) => s.id.slice(0, 2 + s.id.split('|')[1]!.length)))].join(','));
    expect(kinds).toEqual([`p|${R1}`, `p|${R1}`, `s|${R1}`, `p|${R2}`, `s|${R2}`]);
    expect(engine.calls.every((call) => call.length <= 3)).toBe(true);
  });
  it('writes the time it was built into the object metadata', async () => {
    const { deps } = setup();
    await seed(deps);
    await runForecast(deps, { config: CONFIG });
    const res = await deps.objects.get(forecastLatestKey(R1));
    expect(res.status === 'ok' && res.metadata['built-at']).toBe(String(NOW));
  });
});

describe('runForecast: the end of the serving server', () => {
  // the server has a GPU of its own and runs only while there is something to forecast
  it('ends it after the last forecast and before the explanations, which take minutes and need no GPU', async () => {
    const engine = fakeEngine();
    const fixed = fixedExplainer();
    const finishedAtExplanation: number[] = [];
    const { deps } = setup({ engine, explainer: { explain: (input) => { finishedAtExplanation.push(engine.finished); return fixed.explain(input); } } });
    await seed(deps);
    // the first run has the backtest to do as well: a forecast after the end would fail it
    await runForecast(deps, { config: CONFIG });
    expect(finishedAtExplanation).toEqual([1, 1]);
    expect(await deps.objects.get(FORECAST_BACKTEST_KEY)).toMatchObject({ status: 'ok' });
  });
  it('ends it when every region failed', async () => {
    const engine = fakeEngine({ fail: () => 'failed' });
    const { deps } = setup({ engine });
    await seed(deps);
    await expect(runForecast(deps, { config: CONFIG })).rejects.toThrow();
    expect(engine.finished).toBeGreaterThan(0);
  });
  it('ends it when it did not become ready in time, so it does not start for nobody', async () => {
    const engine = fakeEngine({ down: true });
    const { deps } = setup({ engine });
    await seed(deps);
    await expect(runForecast(deps, { config: CONFIG })).rejects.toThrow('forecast: engine');
    expect(engine.finished).toBeGreaterThan(0);
  });
  it('ends it when the run stops before it asks for a forecast, and after the backtest alone', async () => {
    const noCatalog = fakeEngine();
    await expect(runForecast(setup({ engine: noCatalog }).deps, { config: CONFIG })).rejects.toThrow('catalog');
    expect(noCatalog.finished).toBeGreaterThan(0);
    const only = fakeEngine();
    const { deps } = setup({ engine: only });
    await seed(deps);
    await runForecast(deps, { config: CONFIG, backtestOnly: true });
    expect(only.finished).toBeGreaterThan(0);
  });
});

describe('runForecast: series that are left out', () => {
  it('does not send a series of 4 steps and records it as short', async () => {
    const { deps, engine } = setup();
    await seed(deps);
    await addPrice(deps, R1, 'g6.xlarge', 'c', [[ASOF - 3 * HOUR, 0.4]]);
    const world: World = { ...WORLD, [R1]: { types: [{ ...WORLD[R1]!.types[0]!, azs: { a: 0.31, b: 0.33, c: 0.4 } }, ...WORLD[R1]!.types.slice(1)], configs: { ...WORLD[R1]!.configs, 't:new': 'type' } } };
    await writeJsonGz(deps.objects, snapshotKey(R1), snapshotOf(R1, world[R1]!, ASOF));
    await addScore(deps, R1, 't:new', [[ASOF - 3 * HOUR, 5]]);
    await runForecast(deps, { config: CONFIG });
    const one = (await latest(deps, R1))!;
    expect(one.skipped).toEqual({ [p(R1, 'g6.xlarge', 'c')]: 'short', [scoreSeriesId(R1, 't:new')]: 'short' });
    expect(Object.keys(one.prices['g6.xlarge']!)).toEqual([`${R1}a`, `${R1}b`]);
    expect(one.scores['t:new']).toBeUndefined();
    expect(sentIds(engine)).not.toContain(p(R1, 'g6.xlarge', 'c'));
    expect(sentIds(engine)).not.toContain(scoreSeriesId(R1, 't:new'));
  });
  it('sends a series of 5 steps', async () => {
    const { deps, engine } = setup();
    await seed(deps);
    const world: World = { ...WORLD, [R2]: { ...WORLD[R2]!, configs: { 't:g6e.xlarge': 'type', 't:five': 'type' } } };
    await writeJsonGz(deps.objects, snapshotKey(R2), snapshotOf(R2, world[R2]!, ASOF));
    await addScore(deps, R2, 't:five', [[ASOF - 4 * HOUR, 5]]);
    await runForecast(deps, { config: CONFIG });
    expect(engine.calls.flat().find((s) => s.id === scoreSeriesId(R2, 't:five'))!.values).toEqual([5, 5, 5, 5, 5]);
    expect((await latest(deps, R2))!.scores['t:five']).toMatchObject({ last: 5, days: 0 });
  });
  it('records a series the engine did not answer for as engine', async () => {
    const { deps } = setup({ engine: fakeEngine({ drop: [p(R1, 'g6.xlarge', 'b'), scoreSeriesId(R1, 'f:m7g')] }) });
    await seed(deps);
    const result = await runForecast(deps, { config: CONFIG });
    const one = (await latest(deps, R1))!;
    expect(one.skipped).toEqual({ [p(R1, 'g6.xlarge', 'b')]: 'engine', [scoreSeriesId(R1, 'f:m7g')]: 'engine' });
    expect(Object.keys(one.prices['g6.xlarge']!)).toEqual([`${R1}a`]);
    expect(result.count).toBe(8);
  });
  it('records an answer that is not a number, and a history with a negative value, as value', async () => {
    const inner = fakeEngine();
    const engine: ForecastEngine & { calls: EngineSeries[][] } = {
      calls: inner.calls,
      start: () => inner.start(),
      finish: () => inner.finish(),
      async predict(series) {
        const rows = await inner.predict(series);
        if (rows.has(p(R1, 'c7i.xlarge', 'a'))) rows.set(p(R1, 'c7i.xlarge', 'a'), PATH_STEPS.map(() => [0.06, Number.NaN, 0.08]));
        if (rows.has(p(R2, 'm7g.large', 'a'))) rows.set(p(R2, 'm7g.large', 'a'), PATH_STEPS.map(() => [-1, -0.5, -0.1]));
        return rows;
      },
    };
    const { deps } = setup({ engine });
    await seed(deps);
    await addPrice(deps, R1, 'm7g.large', 'a', [[ASOF - DAY, -0.2], [ASOF - 20 * HOUR, 0.49]]);
    await runForecast(deps, { config: CONFIG });
    const one = (await latest(deps, R1))!;
    // an answer with NaN is not stored; a history with a negative value is not sent
    expect(one.skipped).toEqual({ [p(R1, 'c7i.xlarge', 'a')]: 'value', [p(R1, 'm7g.large', 'a')]: 'value' });
    expect(one.prices['c7i.xlarge']).toBeUndefined();
    // (the backtest reads the same series as it was before the negative value, and may send that)
    expect(engine.calls.flat().filter((s) => endOf(s) === ASOF).map((s) => s.id)).not.toContain(p(R1, 'm7g.large', 'a'));
    // a median that is 0 after the cut is not a forecast
    expect((await latest(deps, R2))!.skipped).toEqual({ [p(R2, 'm7g.large', 'a')]: 'value' });
    expect(JSON.stringify(one)).not.toMatch(/NaN|null/);
  });
  it('sends a series that did not change for 89 days and stores the answer as it is', async () => {
    const { deps, engine } = setup({ regions: [R1] });
    const world: World = { [R1]: { types: [{ type: 'r7g.large', od: 0.2, azs: { a: 0.05 } }] } };
    await seed(deps, world, { days: 0 });
    await deps.table.putDays([{ pk: priceSeriesPk(R1, 'r7g.large', `${R1}a`), day: dayKey(ASOF - 89 * DAY), points: [[ASOF - 89 * DAY, 0.05]] }]);
    await runForecast(deps, { config: { ...CONFIG, explain: [] } });
    const sent = engine.calls.flat().find((s) => s.id === p(R1, 'r7g.large', 'a'))!;
    expect(sent.values).toHaveLength(89 * 24 + 1);
    expect(new Set(sent.values)).toEqual(new Set([0.05]));
    expect((await latest(deps, R1))!.prices['r7g.large']![`${R1}a`]).toEqual({ last: 0.05, avg7: 0.05, days: 89, q: PATH_STEPS.map(() => [0.0475, 0.05, 0.054]) });
  });
  it('sends a price without a stored point in the 90 days as a flat series of the full length, and does not call it short', async () => {
    const { deps, engine } = setup({ regions: [R1] });
    const world: World = { [R1]: { types: [{ type: 'r7g.large', od: 0.2, azs: { a: 0.05, b: 0.06 } }], configs: { 't:none': 'type' } } };
    await seed(deps, world, { days: 0 });
    // a: its last change is older than a day item lives; b: no point at all. Both have a Spot price now.
    await deps.table.putDays([{ pk: priceSeriesPk(R1, 'r7g.large', `${R1}a`), day: dayKey(ASOF - 100 * DAY), points: [[ASOF - 100 * DAY, 0.05]] }]);
    await runForecast(deps, { config: { ...CONFIG, explain: [] } });
    const one = (await latest(deps, R1))!;
    // a score has no value now to stand in for its history
    expect(one.skipped).toEqual({ [scoreSeriesId(R1, 't:none')]: 'short' });
    for (const [letter, price] of [['a', 0.05], ['b', 0.06]] as const) {
      const sent = engine.calls.flat().find((s) => s.id === p(R1, 'r7g.large', letter) && endOf(s) === ASOF)!;
      expect(sent.values).toHaveLength(2160);
      expect(new Set(sent.values)).toEqual(new Set([price]));
      expect(one.prices['r7g.large']![`${R1}${letter}`]).toMatchObject({ last: price, avg7: price, days: 90 });
    }
  });
  it('reads at most 90 days and sends at most 2,160 steps', async () => {
    const { deps, engine } = setup({ regions: [R1] });
    const world: World = { [R1]: { types: [{ type: 'r7g.large', od: 0.2, azs: { a: 0.05 } }] } };
    await seed(deps, world, { days: 0 });
    await addPrice(deps, R1, 'r7g.large', 'a', [[ASOF - 90 * DAY, 0.04], [ASOF - 40 * DAY, 0.05]]);
    await runForecast(deps, { config: { ...CONFIG, explain: [] } });
    const sent = engine.calls.flat().find((s) => s.id === p(R1, 'r7g.large', 'a'))!;
    expect(sent.values).toHaveLength(2160);
    expect(endOf(sent)).toBe(ASOF);
    expect((await latest(deps, R1))!.prices['r7g.large']![`${R1}a`]!.days).toBe(90);
  });
  it('stores a score history of 20 hours with 0 days', async () => {
    const { deps } = setup({ regions: [R1] });
    const world: World = { [R1]: { types: [{ type: 'g6.xlarge', gpu: true, od: 1, azs: { a: 0.31 }, config: 't:g6.xlarge' }], configs: { 't:g6.xlarge': 'type' } } };
    await seed(deps, world, { days: 0 });
    await addPrice(deps, R1, 'g6.xlarge', 'a', [[ASOF - 5 * DAY, 0.31]]);
    await addScore(deps, R1, 't:g6.xlarge', [[ASOF - 19 * HOUR, 6], [ASOF - 2 * HOUR, 8]]);
    await runForecast(deps, { config: { ...CONFIG, explain: [] } });
    const score = (await latest(deps, R1))!.scores['t:g6.xlarge']!;
    expect(score.days).toBe(0);
    expect(score.last).toBe(8);
    expect(score.q[0]).toEqual([7.6, 8, 8.64]);
  });
});

describe('runForecast: failures', () => {
  const failsFor = (region: string) => fakeEngine({ fail: (series) => (series.some((s) => s.id.startsWith(`p|${region}|`)) ? 'failed' : null) });

  it('keeps the earlier object of a region whose request failed, writes the others and ends with an error', async () => {
    const first = setup({ now: NOW - HOUR });
    await seed(first.deps);
    await runForecast(first.deps, { config: CONFIG });
    const before = await bytesOf(first.deps, forecastLatestKey(R2));
    expect(before).not.toBeNull();

    const deps = first.deps;
    deps.clock.now = NOW;
    deps.engine = failsFor(R2);
    await expect(runForecast(deps, { config: CONFIG })).rejects.toThrow(`forecast: ${R2}`);
    expect(await bytesOf(deps, forecastLatestKey(R2))).toBe(before);
    expect((await latest(deps, R1))!.generatedAt).toBe(ASOF);
    expect(deps.logs).toContainEqual(expect.objectContaining({ job: 'forecast', region: R2, ok: false }));
  });
  it('records the error in the collection status and keeps the time of the last good run', async () => {
    const { deps } = setup({ now: NOW - HOUR });
    await seed(deps);
    expect((await runOnce(deps, 'forecast', () => runForecast(deps, { config: CONFIG }))).failed).toEqual([]);
    deps.clock.now = NOW;
    deps.engine = failsFor(R1);
    expect((await runOnce(deps, 'forecast', () => runForecast(deps, { config: CONFIG }))).failed).toEqual(['all']);
    const status = (await deps.table.getItem<CollectStatus>(PK_COLLECT, collectSk('forecast', 'all')))!;
    expect(status.okAt).toBe(NOW - HOUR);
    expect(status.count).toBe(10);
    expect(status.errAt).toBe(NOW);
    expect(status.err).toContain(`forecast: ${R1}`);
  });
  it('fails a region whose series were sent and of which the model made no forecast, and keeps its earlier object', async () => {
    const { deps } = setup({ now: NOW - HOUR });
    await seed(deps);
    expect((await runOnce(deps, 'forecast', () => runForecast(deps, { config: CONFIG }))).failed).toEqual([]);
    const before = await bytesOf(deps, forecastLatestKey(R2));
    expect(before).not.toBeNull();

    // the server answers, and refuses every series of one Region (a 400 or a 413 down to the single series)
    const inner = fakeEngine();
    deps.clock.now = NOW;
    deps.engine = {
      start: () => inner.start(),
      finish: () => inner.finish(),
      async predict(series) {
        const rows = await inner.predict(series);
        for (const id of [...rows.keys()]) if (id.split('|')[1] === R2) rows.delete(id);
        return rows;
      },
    };
    expect((await runOnce(deps, 'forecast', () => runForecast(deps, { config: CONFIG }))).failed).toEqual(['all']);
    expect(await bytesOf(deps, forecastLatestKey(R2))).toBe(before);
    expect((await latest(deps, R1))!.generatedAt).toBe(ASOF);
    expect(deps.logs).toContainEqual(expect.objectContaining({ job: 'forecast', region: R2, ok: false }));
    const status = (await deps.table.getItem<CollectStatus>(PK_COLLECT, collectSk('forecast', 'all')))!;
    expect(status.okAt).toBe(NOW - HOUR);
    expect(status.err).toContain(`forecast: ${R2}`);
    expect(status.err).toContain('the model made no forecast of the 4 series it was sent');
  });
  it('fails a region whose score request failed after its prices were answered, and writes nothing for it', async () => {
    const { deps } = setup({ engine: fakeEngine({ fail: (series) => (series.some((s) => s.id.startsWith(`s|${R1}|`)) ? 'unavailable' : null) }) });
    await seed(deps);
    await expect(runForecast(deps, { config: CONFIG })).rejects.toThrow(`forecast: ${R1}`);
    expect(await latest(deps, R1)).toBeNull();
    expect((await latest(deps, R2))!.generatedAt).toBe(ASOF);
  });
  it('fails a region without a snapshot the same way', async () => {
    const { deps, engine } = setup();
    await seed(deps, WORLD, { snapshots: [R1] });
    await expect(runForecast(deps, { config: CONFIG })).rejects.toThrow(`forecast: ${R2}`);
    expect(await latest(deps, R2)).toBeNull();
    expect((await latest(deps, R1))!.generatedAt).toBe(ASOF);
    expect(sentIds(engine).some((id) => id.includes(`|${R2}|`))).toBe(false);
  });
  it('names every region that failed', async () => {
    const { deps } = setup({ engine: fakeEngine({ fail: () => 'failed' }) });
    await seed(deps);
    await expect(runForecast(deps, { config: CONFIG })).rejects.toThrow(new RegExp(`forecast: ${R1}.*forecast: ${R2}`));
  });
  it('writes nothing and ends with an error when the engine does not start', async () => {
    const { deps, engine, explained } = setup({ engine: fakeEngine({ down: true }) });
    await seed(deps);
    await expect(runForecast(deps, { config: CONFIG })).rejects.toThrow('forecast: engine');
    for (const key of [forecastLatestKey(R1), forecastLatestKey(R2), forecastHistoryKey(dayKey(NOW), R1), FORECAST_BACKTEST_KEY, FORECAST_ACCURACY_KEY]) {
      expect((await deps.objects.get(key)).status, key).toBe('missing');
    }
    expect(engine.calls).toHaveLength(0);
    expect(explained).toHaveLength(0);
  });
  it('fails without a catalog before it asks the engine for a forecast', async () => {
    const { deps, engine } = setup();
    await expect(runForecast(deps, { config: CONFIG })).rejects.toThrow('forecast: catalog');
    expect(engine.calls).toHaveLength(0);
  });
});

describe('runForecast: general types in groups', () => {
  const GENERAL = ['m7g.large', 'm7i.large', 'r7g.large', 'c7g.large', 'c6i.large', 'r6i.large', 't4g.small', 'm6a.large', 'c7a.large', 'x2gd.large', 'i4i.large', 'm5.large'];
  const world: World = {
    [R1]: {
      types: [
        { type: 'g6.xlarge', gpu: true, od: 1, azs: { a: 0.31 }, config: 't:g6.xlarge' },
        { type: 'c7i.xlarge', od: 0.2, azs: { a: 0.07 } },
        ...GENERAL.map((type) => ({ type, od: 0.2, azs: { a: 0.05 } })),
      ],
      configs: { 't:g6.xlarge': 'type' },
    },
  };
  const config: ForecastConfig = { chunk: 64, generalGroups: 6, explain: [{ type: 'c7i.xlarge', region: R1 }] };
  const forecastIds = (calls: EngineSeries[][], asOf: number): string[] => calls.flat().filter((s) => endOf(s) === asOf).map((s) => s.id);

  it('sends everything in the first run, then GPU types, scores and the daily list every run and each other general type once in six runs', async () => {
    const { deps, engine } = setup({ regions: [R1], now: NOW });
    await seed(deps, world, { days: 30 });
    await writeJsonGz(deps.objects, FORECAST_BACKTEST_KEY, { madeAt: ASOF - 7 * DAY, price: {}, score: {} } satisfies EvalDay);
    await runForecast(deps, { config });
    expect(forecastIds(engine.calls, ASOF).sort()).toEqual([...world[R1]!.types.map((t) => p(R1, t.type, 'a')), scoreSeriesId(R1, 't:g6.xlarge')].sort());

    const perType = new Map<string, number[]>();
    for (let hour = 1; hour <= 6; hour++) {
      engine.calls.length = 0;
      deps.clock.now = NOW + hour * HOUR;
      await runForecast(deps, { config });
      const ids = forecastIds(engine.calls, ASOF + hour * HOUR);
      expect(ids, `hour ${hour}`).toEqual(expect.arrayContaining([p(R1, 'g6.xlarge', 'a'), p(R1, 'c7i.xlarge', 'a'), scoreSeriesId(R1, 't:g6.xlarge')]));
      for (const type of GENERAL) if (ids.includes(p(R1, type, 'a'))) perType.set(type, [...(perType.get(type) ?? []), hour]);
      const one = (await latest(deps, R1))!;
      expect(one.generatedAt).toBe(ASOF + hour * HOUR);
      for (const type of GENERAL) {
        const stored = one.prices[type]![`${R1}a`]!;
        const sentAt = perType.get(type)?.at(-1);
        // a type that was not sent keeps the values and the forecast time of the run that made them
        expect(stored.at, `${type} at hour ${hour}`).toBe(sentAt === hour ? undefined : ASOF + (sentAt ?? 0) * HOUR);
      }
      expect(one.prices['g6.xlarge']![`${R1}a`]!.at).toBeUndefined();
    }
    expect(GENERAL.map((type) => perType.get(type)?.length ?? 0)).toEqual(GENERAL.map(() => 1));
    // the twelve types are spread over more than one run
    expect(new Set([...perType.values()].flat()).size).toBeGreaterThan(1);
  });
  it('sends a type that is not in the earlier object, whatever its group', async () => {
    const { deps, engine } = setup({ regions: [R1], now: NOW });
    await seed(deps, world, { days: 30 });
    await writeJsonGz(deps.objects, FORECAST_BACKTEST_KEY, { madeAt: ASOF - 7 * DAY, price: {}, score: {} } satisfies EvalDay);
    await runForecast(deps, { config });
    const added: World = { [R1]: { ...world[R1]!, types: [...world[R1]!.types, { type: 'z1d.large', od: 0.3, azs: { a: 0.09 } }] } };
    await writeJsonGz(deps.objects, snapshotKey(R1), snapshotOf(R1, added[R1]!, ASOF));
    await addPrice(deps, R1, 'z1d.large', 'a', [[ASOF - 9 * DAY, 0.09]]);
    engine.calls.length = 0;
    deps.clock.now = NOW + HOUR;
    await runForecast(deps, { config });
    expect(forecastIds(engine.calls, ASOF + HOUR)).toContain(p(R1, 'z1d.large', 'a'));
    expect((await latest(deps, R1))!.prices['z1d.large']![`${R1}a`]!.at).toBeUndefined();
  });
  it('sends every type again when its earlier forecast is a round of runs old', async () => {
    const { deps, engine } = setup({ regions: [R1], now: NOW });
    await seed(deps, world, { days: 30 });
    await writeJsonGz(deps.objects, FORECAST_BACKTEST_KEY, { madeAt: ASOF - 7 * DAY, price: {}, score: {} } satisfies EvalDay);
    await runForecast(deps, { config });
    engine.calls.length = 0;
    deps.clock.now = NOW + 8 * HOUR; // seven runs were missed
    await runForecast(deps, { config });
    expect(forecastIds(engine.calls, ASOF + 8 * HOUR).filter((id) => id.startsWith('p|'))).toHaveLength(world[R1]!.types.length);
    const one = (await latest(deps, R1))!;
    expect(Object.values(one.prices).flatMap((azs) => Object.values(azs)).filter((series) => series.at !== undefined)).toEqual([]);
  });
  it('does not keep a forecast another model made', async () => {
    const { deps } = setup({ regions: [R1], now: NOW });
    await seed(deps, world, { days: 30 });
    await writeJsonGz(deps.objects, FORECAST_BACKTEST_KEY, { madeAt: ASOF - 7 * DAY, price: {}, score: {} } satisfies EvalDay);
    await runForecast(deps, { config });
    const other = fakeEngine({ model: 'chronos-3-large@test' });
    deps.engine = other;
    deps.clock.now = NOW + HOUR;
    await runForecast(deps, { config });
    expect(forecastIds(other.calls, ASOF + HOUR).filter((id) => id.startsWith('p|'))).toHaveLength(world[R1]!.types.length);
    const one = (await latest(deps, R1))!;
    expect(one.model).toBe('chronos-3-large@test');
    expect(Object.values(one.prices).flatMap((azs) => Object.values(azs)).filter((series) => series.at !== undefined)).toEqual([]);
  });
  it('compares a copy when its own 24 hours have passed, and a forecast it kept from an earlier run with the value 24 hours after that run', async () => {
    const at = (day: number, hour: number): number => Date.UTC(2026, 11, day, hour, 25, 0) / 1000;
    const { deps } = setup({ regions: [R1], now: at(20, 23) });
    await seed(deps, world, { days: 30, at: gridEnd(at(20, 23)) });
    await writeJsonGz(deps.objects, FORECAST_BACKTEST_KEY, { madeAt: 1, price: {}, score: {} } satisfies EvalDay);
    await runForecast(deps, { config });
    // the first run of the next day comes four hours later: its copy holds forecasts the run before made
    deps.clock.now = at(21, 3);
    await runForecast(deps, { config });
    const copy = (await readJsonGz<RegionForecast>(deps.objects, forecastHistoryKey('2026-12-21', R1)))!;
    const keptType = GENERAL.find((type) => copy.prices[type]![`${R1}a`]!.at !== undefined)!;
    expect(copy.prices[keptType]![`${R1}a`]!.at).toBe(gridEnd(at(20, 23)));
    // two prices move by 10 percent at 01:00 the day after: after the target time of the kept forecast (23:00) and before that of the copy (03:00)
    const moved = gridEnd(at(22, 1));
    await addPrice(deps, R1, keptType, 'a', [[moved, 0.055]]);
    await addPrice(deps, R1, 'g6.xlarge', 'a', [[moved, 0.341]]);
    deps.clock.now = at(22, 1);
    await runForecast(deps, { config });
    expect(await readJsonGz<EvalDay>(deps.objects, forecastEvalKey('2026-12-21'))).toBeNull();
    deps.clock.now = at(22, 3);
    await runForecast(deps, { config });
    const day = (await readJsonGz<EvalDay>(deps.objects, forecastEvalKey('2026-12-21')))!;
    expect(Object.keys(day.price)).toHaveLength(world[R1]!.types.length);
    expect(day.price[pairKey(R1, keptType)]!['24h']).toMatchObject({ n: 1, ape: 0 });
    expect(day.price[pairKey(R1, 'g6.xlarge')]!['24h']!.ape).toBeCloseTo(9.090909, 4);
  });
  it('counts only the series this run made', async () => {
    const { deps } = setup({ regions: [R1], now: NOW });
    await seed(deps, world, { days: 30 });
    await writeJsonGz(deps.objects, FORECAST_BACKTEST_KEY, { madeAt: ASOF - 7 * DAY, price: {}, score: {} } satisfies EvalDay);
    expect((await runForecast(deps, { config })).count).toBe(15);
    deps.clock.now = NOW + HOUR;
    const second = await runForecast(deps, { config });
    expect(second.count).toBeGreaterThanOrEqual(3);
    expect(second.count).toBeLessThan(15);
  });
});

describe('runForecast: once a day', () => {
  const D1 = NOW - DAY; // the same time the day before
  const evalOf = (deps: FakeDeps, t: number) => readJsonGz<EvalDay>(deps.objects, forecastEvalKey(dayKey(t)));

  it('copies the object of each region once per UTC day', async () => {
    const { deps } = setup();
    await seed(deps);
    await runForecast(deps, { config: CONFIG });
    const key = forecastHistoryKey('2026-12-21', R1);
    const copy = await bytesOf(deps, key);
    expect(copy).toBe(await bytesOf(deps, forecastLatestKey(R1)));
    expect(await bytesOf(deps, forecastHistoryKey('2026-12-21', R2))).not.toBeNull();
    deps.clock.now = NOW + HOUR;
    await runForecast(deps, { config: CONFIG });
    expect(await bytesOf(deps, key)).toBe(copy);
    expect(await bytesOf(deps, forecastLatestKey(R1))).not.toBe(copy);
    // the next day gets its own copy
    deps.clock.now = NOW + DAY;
    await runForecast(deps, { config: CONFIG });
    expect((await readJsonGz<RegionForecast>(deps.objects, forecastHistoryKey('2026-12-22', R1)))!.generatedAt).toBe(ASOF + DAY);
    expect(await bytesOf(deps, key)).toBe(copy);
  });
  it('does not copy the object of a region that failed, and copies it in the next good run', async () => {
    const { deps } = setup();
    await seed(deps);
    deps.engine = fakeEngine({ fail: (series) => (series.some((s) => s.id.startsWith(`p|${R2}|`)) ? 'failed' : null) });
    await expect(runForecast(deps, { config: CONFIG })).rejects.toThrow();
    expect(await bytesOf(deps, forecastHistoryKey('2026-12-21', R2))).toBeNull();
    expect(await bytesOf(deps, forecastHistoryKey('2026-12-21', R1))).not.toBeNull();
    deps.engine = fakeEngine();
    deps.clock.now = NOW + HOUR;
    await runForecast(deps, { config: CONFIG });
    expect((await readJsonGz<RegionForecast>(deps.objects, forecastHistoryKey('2026-12-21', R2)))!.generatedAt).toBe(ASOF + HOUR);
  });
  it('compares the forecasts of the day before with what happened, 24 hours later, and only once', async () => {
    const { deps } = setup({ now: D1 });
    await seed(deps, WORLD, { at: gridEnd(D1) });
    await runForecast(deps, { config: CONFIG });
    expect(await evalOf(deps, D1)).toBeNull();
    // 23 hours later nothing is due
    deps.clock.now = NOW - HOUR;
    await runForecast(deps, { config: CONFIG });
    expect(await evalOf(deps, D1)).toBeNull();
    // the price of one AZ moved by 10 percent and the score by 2 before the target time
    await addPrice(deps, R1, 'g6.xlarge', 'a', [[ASOF - 6 * HOUR, 0.341]]);
    await addScore(deps, R1, 't:g6.xlarge', [[ASOF - 6 * HOUR, 9]]);
    deps.clock.now = NOW;
    await runForecast(deps, { config: CONFIG });
    const day = (await evalOf(deps, D1))!;
    expect(day.madeAt).toBe(gridEnd(D1));
    const g6 = day.price[pairKey(R1, 'g6.xlarge')]!;
    expect(Object.keys(g6)).toEqual(['24h']);
    expect(g6['24h']).toMatchObject({ n: 2, bt: 0 });
    // AZ a: forecast 0.31, actual 0.341 -> 9.09 percent off and outside 0.2945 to 0.3348; AZ b: exact and inside
    expect(g6['24h']!.ape).toBeCloseTo(9.090909, 4);
    expect(g6['24h']!.hits).toBe(1);
    expect(day.price[pairKey(R2, 'g6e.xlarge')]!['24h']).toMatchObject({ n: 2, ape: 0, hits: 2 });
    expect(day.score[configKey(R1, 't:g6.xlarge')]!['24h']).toMatchObject({ n: 1, hits: 0 });
    expect(day.score[configKey(R1, 't:g6.xlarge')]!['24h']!.ape).toBeCloseTo(22.222222, 4);
    // the same time again, and an hour later: the cells stay as they are, and the copy is not read again
    const before = JSON.stringify(day);
    const read: string[] = [];
    const get = deps.objects.get.bind(deps.objects);
    deps.objects.get = async (key, opts) => {
      read.push(key);
      return get(key, opts);
    };
    await runForecast(deps, { config: CONFIG });
    expect(JSON.stringify(await evalOf(deps, D1))).toBe(before);
    expect(read).not.toContain(forecastHistoryKey(dayKey(D1), R1));
    expect(read).not.toContain(forecastHistoryKey(dayKey(D1), R2));
    await addPrice(deps, R1, 'g6.xlarge', 'b', [[ASOF, 0.5]]);
    deps.clock.now = NOW + HOUR;
    await runForecast(deps, { config: CONFIG });
    expect(JSON.stringify(await evalOf(deps, D1))).toBe(before);
  });
  it('writes no object of a day when none of its samples can be counted', async () => {
    const { deps } = setup({ regions: [R1], now: D1 });
    const world: World = { [R1]: { types: [{ type: 'r7g.large', od: 0.2, azs: { a: 0.05 } }] } };
    await seed(deps, world, { at: gridEnd(D1) });
    await runForecast(deps, { config: { ...CONFIG, explain: [] } });
    // an error in percent cannot be taken of a price of 0 at the target time
    await addPrice(deps, R1, 'r7g.large', 'a', [[ASOF - 2 * HOUR, 0]]);
    // no forecast is made of a series that ends at 0; a type the copy of the day before does not have keeps the run of the Region a good one
    await writeJsonGz(deps.objects, snapshotKey(R1), snapshotOf(R1, { types: [...world[R1]!.types, { type: 'c7i.xlarge', od: 0.2, azs: { a: 0.07 } }] }, gridEnd(D1)));
    await addPrice(deps, R1, 'c7i.xlarge', 'a', [[ASOF - 2 * DAY, 0.07]]);
    deps.clock.now = NOW;
    await runForecast(deps, { config: { ...CONFIG, explain: [] } });
    expect(await evalOf(deps, D1)).toBeNull();
  });
  it('adds the 7-day cells of the history of seven days ago', async () => {
    const { deps } = setup({ now: NOW - 7 * DAY });
    await seed(deps, WORLD, { at: ASOF - 7 * DAY, days: 20 });
    await runForecast(deps, { config: CONFIG });
    deps.clock.now = NOW - 6 * DAY;
    await runForecast(deps, { config: CONFIG });
    const early = (await evalOf(deps, NOW - 7 * DAY))!;
    expect(Object.keys(early.price[pairKey(R1, 'g6.xlarge')]!)).toEqual(['24h']);
    await addPrice(deps, R1, 'g6.xlarge', 'b', [[ASOF - 2 * DAY, 0.363]]);
    deps.clock.now = NOW;
    await runForecast(deps, { config: CONFIG });
    const day = (await evalOf(deps, NOW - 7 * DAY))!;
    const g6 = day.price[pairKey(R1, 'g6.xlarge')]!;
    expect(Object.keys(g6).sort()).toEqual(['24h', '7d']);
    expect(g6['24h']).toEqual(early.price[pairKey(R1, 'g6.xlarge')]!['24h']);
    expect(g6['7d']).toMatchObject({ n: 2, hits: 1 });
    expect(g6['7d']!.ape).toBeCloseTo(9.090909, 4);
    // the history of six days ago is older than the three days a 24-hour comparison looks back
    expect(await evalOf(deps, NOW - 6 * DAY)).toBeNull();
  });
  it('evaluates a history of three days ago after days without a run', async () => {
    const { deps } = setup({ now: NOW - 3 * DAY });
    await seed(deps, WORLD, { at: ASOF - 3 * DAY, days: 20 });
    await runForecast(deps, { config: CONFIG });
    deps.clock.now = NOW;
    await runForecast(deps, { config: CONFIG });
    expect((await evalOf(deps, NOW - 3 * DAY))!.price[pairKey(R1, 'g6.xlarge')]!['24h']).toMatchObject({ n: 2, ape: 0 });
  });
  it('does not evaluate the 24 hours of a history of four days ago', async () => {
    const { deps } = setup({ now: NOW - 4 * DAY });
    await seed(deps, WORLD, { at: ASOF - 4 * DAY, days: 20 });
    await runForecast(deps, { config: CONFIG });
    deps.clock.now = NOW;
    await runForecast(deps, { config: CONFIG });
    expect(await evalOf(deps, NOW - 4 * DAY)).toBeNull();
  });
  it('adds the 7-day cells of a history of nine days ago, and not of ten', async () => {
    const nine = setup({ now: NOW - 9 * DAY });
    await seed(nine.deps, WORLD, { at: ASOF - 9 * DAY, days: 20 });
    await runForecast(nine.deps, { config: CONFIG });
    nine.deps.clock.now = NOW;
    await runForecast(nine.deps, { config: CONFIG });
    expect(Object.keys((await evalOf(nine.deps, NOW - 9 * DAY))!.price[pairKey(R1, 'g6.xlarge')]!)).toEqual(['7d']);
    const ten = setup({ now: NOW - 10 * DAY });
    await seed(ten.deps, WORLD, { at: ASOF - 10 * DAY, days: 20 });
    await runForecast(ten.deps, { config: CONFIG });
    ten.deps.clock.now = NOW;
    await runForecast(ten.deps, { config: CONFIG });
    expect(await evalOf(ten.deps, NOW - 10 * DAY)).toBeNull();
  });
  it('rewrites the error sums the screen reads', async () => {
    const { deps } = setup({ now: D1 });
    await seed(deps, WORLD, { at: gridEnd(D1) });
    await runForecast(deps, { config: CONFIG });
    const first = (await readJsonGz<AccuracyFile>(deps.objects, FORECAST_ACCURACY_KEY))!;
    expect(first.builtAt).toBe(D1);
    await addPrice(deps, R1, 'g6.xlarge', 'a', [[ASOF - 6 * HOUR, 0.341]]);
    deps.clock.now = NOW;
    await runForecast(deps, { config: CONFIG });
    const file = (await readJsonGz<AccuracyFile>(deps.objects, FORECAST_ACCURACY_KEY))!;
    expect(file.builtAt).toBe(NOW);
    const backtestN = first.price.gpu['24h']?.n ?? 0;
    // the two GPU types have two AZs each, the three general series one each
    expect(file.price.gpu['24h']!.n).toBe(backtestN + 4);
    expect(file.price.general['24h']!.n).toBe((first.price.general['24h']?.n ?? 0) + 3);
    expect(file.price.own[pairKey(R1, 'g6.xlarge')]!['24h']!.n).toBe((first.price.own[pairKey(R1, 'g6.xlarge')]?.['24h']?.n ?? 0) + 2);
    expect(file.score.all['24h']!.n).toBe(3);
    expect(file.score.own[configKey(R1, 'f:m7g')]!['24h']!.n).toBe(1);
  });
});

describe('runForecast: the backtest', () => {
  const backtestOf = (deps: FakeDeps) => readJsonGz<EvalDay>(deps.objects, FORECAST_BACKTEST_KEY);
  const CUT = ASOF - 7 * DAY;

  it('forecasts the price series from seven days ago in the first run and stores what both horizons missed by', async () => {
    const { deps, engine } = setup();
    await seed(deps, WORLD, { days: 20 });
    // after the cut: one AZ moved by 10 percent four days ago, to a value nothing before the cut has
    await addPrice(deps, R1, 'g6.xlarge', 'a', [[ASOF - 4 * DAY, 0.341], [ASOF - 3 * DAY + 60, 0.31]]);
    await runForecast(deps, { config: CONFIG });
    const back = engine.calls.flat().filter((s) => endOf(s) === CUT);
    expect(back.map((s) => s.id).sort()).toEqual([p(R1, 'c7i.xlarge', 'a'), p(R1, 'g6.xlarge', 'a'), p(R1, 'g6.xlarge', 'b'), p(R1, 'm7g.large', 'a'), p(R2, 'g6e.xlarge', 'a'), p(R2, 'g6e.xlarge', 'b'), p(R2, 'm7g.large', 'a')].sort());
    // nothing after the cut was sent: neither the price of today nor the move of four days ago
    const a = back.find((s) => s.id === p(R1, 'g6.xlarge', 'a'))!;
    expect(a.values).toHaveLength(13 * 24 + 1);
    expect(new Set(a.values)).toEqual(new Set([0.2945]));
    expect(back.every((s) => s.values.every((v) => Number.isFinite(v)))).toBe(true);

    const day = (await backtestOf(deps))!;
    expect(day.madeAt).toBe(CUT);
    expect(Object.keys(day.score)).toEqual([]);
    const g6 = day.price[pairKey(R1, 'g6.xlarge')]!;
    expect(g6['24h']).toMatchObject({ n: 2, bt: 2, ape: 0, hits: 2 });
    // 7 days later the prices are 0.31 and 0.33, forecast from 0.2945 and 0.3135
    expect(g6['7d']).toMatchObject({ n: 2, bt: 2, hits: 2 });
    expect(g6['7d']!.ape).toBeCloseTo(10, 4);
    const file = (await readJsonGz<AccuracyFile>(deps.objects, FORECAST_ACCURACY_KEY))!;
    expect(file.price.gpu['24h']).toMatchObject({ n: 4, bt: 4 });
    expect(file.price.general['7d']).toMatchObject({ n: 3, bt: 3 });
  });
  it('leaves out a series with under 5 steps before the cut', async () => {
    const { deps, engine } = setup({ regions: [R1] });
    const world: World = { [R1]: { types: [{ type: 'g6.xlarge', gpu: true, od: 1, azs: { a: 0.31, b: 0.33 } }] } };
    await seed(deps, world, { days: 0 });
    await addPrice(deps, R1, 'g6.xlarge', 'a', [[CUT - 4 * HOUR, 0.3]]);
    await addPrice(deps, R1, 'g6.xlarge', 'b', [[CUT - 3 * HOUR, 0.3]]);
    await runForecast(deps, { config: { ...CONFIG, explain: [] } });
    expect(engine.calls.flat().filter((s) => endOf(s) === CUT).map((s) => s.id)).toEqual([p(R1, 'g6.xlarge', 'a')]);
    expect((await backtestOf(deps))!.price[pairKey(R1, 'g6.xlarge')]!['24h']!.n).toBe(1);
  });
  it('leaves out a series with a negative value before the cut', async () => {
    const { deps, engine } = setup({ regions: [R1] });
    const world: World = { [R1]: { types: [{ type: 'g6.xlarge', gpu: true, od: 1, azs: { a: 0.31, b: 0.33 } }] } };
    await seed(deps, world, { days: 20 });
    await addPrice(deps, R1, 'g6.xlarge', 'b', [[CUT - 2 * DAY, -0.1], [CUT - DAY, 0.3135]]);
    await runForecast(deps, { config: { ...CONFIG, explain: [] } });
    expect(engine.calls.flat().filter((s) => endOf(s) === CUT).map((s) => s.id)).toEqual([p(R1, 'g6.xlarge', 'a')]);
    expect((await backtestOf(deps))!.price[pairKey(R1, 'g6.xlarge')]!['24h']!.n).toBe(1);
  });
  it('is not done again when its object is there', async () => {
    const { deps, engine } = setup();
    await seed(deps, WORLD, { days: 20 });
    await runForecast(deps, { config: CONFIG });
    const before = await bytesOf(deps, FORECAST_BACKTEST_KEY);
    engine.calls.length = 0;
    deps.clock.now = NOW + HOUR;
    await runForecast(deps, { config: CONFIG });
    expect(engine.calls.flat().filter((s) => endOf(s) !== ASOF + HOUR)).toEqual([]);
    expect(await bytesOf(deps, FORECAST_BACKTEST_KEY)).toBe(before);
  });
  it('does only the backtest when asked to, also when its object is there', async () => {
    const { deps, engine, explained } = setup();
    await seed(deps, WORLD, { days: 20 });
    await writeJsonGz(deps.objects, FORECAST_BACKTEST_KEY, { madeAt: 1, price: {}, score: {} } satisfies EvalDay);
    const result = await runForecast(deps, { config: CONFIG, backtestOnly: true });
    expect(result).toEqual({ count: 7 });
    expect((await backtestOf(deps))!.madeAt).toBe(CUT);
    expect(engine.calls.flat().every((s) => endOf(s) === CUT && s.id.startsWith('p|'))).toBe(true);
    for (const key of [forecastLatestKey(R1), forecastLatestKey(R2), forecastHistoryKey(dayKey(NOW), R1), FORECAST_ACCURACY_KEY, forecastEvalKey(dayKey(NOW - DAY))]) {
      expect((await deps.objects.get(key)).status, key).toBe('missing');
    }
    expect(explained).toHaveLength(0);
    expect(await readExplanation(deps.table, R1, 'g6.xlarge')).toBeNull();
  });
  it('builds the error sums again in the run after a backtest that was done alone, and not in a run that added nothing', async () => {
    const { deps } = setup();
    await seed(deps, WORLD, { days: 20 });
    const builtAt = async (): Promise<number> => (await readJsonGz<AccuracyFile>(deps.objects, FORECAST_ACCURACY_KEY))!.builtAt;
    await runForecast(deps, { config: CONFIG });
    expect(await builtAt()).toBe(NOW);
    deps.clock.now = NOW + HOUR;
    await runForecast(deps, { config: CONFIG });
    expect(await builtAt()).toBe(NOW);
    deps.clock.now = NOW + 2 * HOUR;
    await runForecast(deps, { config: CONFIG, backtestOnly: true });
    expect(await builtAt()).toBe(NOW);
    deps.clock.now = NOW + 3 * HOUR;
    await runForecast(deps, { config: CONFIG });
    expect(await builtAt()).toBe(NOW + 3 * HOUR);
    expect((await readJsonGz<AccuracyFile>(deps.objects, FORECAST_ACCURACY_KEY))!.price.gpu['24h']).toMatchObject({ n: 4, bt: 4 });
    deps.clock.now = NOW + 4 * HOUR;
    await runForecast(deps, { config: CONFIG });
    expect(await builtAt()).toBe(NOW + 3 * HOUR);
  });
  it('writes no backtest object when a region failed, and tries again in the next run', async () => {
    const { deps } = setup();
    await seed(deps, WORLD, { days: 20 });
    deps.engine = fakeEngine({ fail: (series) => (series.some((s) => s.id.startsWith(`p|${R2}|`) && endOf(s) === CUT) ? 'failed' : null) });
    await expect(runForecast(deps, { config: CONFIG })).rejects.toThrow('forecast: backtest');
    expect(await backtestOf(deps)).toBeNull();
    // the forecasts themselves were written
    expect((await latest(deps, R2))!.generatedAt).toBe(ASOF);
    deps.engine = fakeEngine();
    deps.clock.now = NOW + HOUR;
    await runForecast(deps, { config: CONFIG });
    expect((await backtestOf(deps))!.madeAt).toBe(CUT + HOUR);
  });
});

describe('runForecast: explanations of the daily list', () => {
  const usedToday = async (deps: FakeDeps): Promise<number> =>
    (await createLimits({ table: deps.table, now: deps.now, perDay: 300, perVisitorHour: 10 }).usage()).used;

  it('makes one explanation per pair of the list, from the forecast of this run', async () => {
    const { deps, explained } = setup();
    await seed(deps);
    await runForecast(deps, { config: CONFIG });
    expect(explained.map((i) => [i.region, i.type])).toEqual([[R1, 'g6.xlarge'], [R2, 'g6e.xlarge']]);
    const input = explained[0]!;
    expect(input.azs.map((a) => [a.az, a.last, a.historyDays])).toEqual([[`${R1}a`, 0.31, 10], [`${R1}b`, 0.33, 10]]);
    expect(input.azs[0]!.h24).toEqual([0.2945, 0.31, 0.3348]);
    expect(input.azs[0]!.stats).toMatchObject({ min90: 0.2945, max90: 0.31, changes30d: 1 });
    expect(input.spec.gpu).toBe('1 x NVIDIA L4');
    expect(input.onDemand).toBe(0.9896);
    expect(input.interruption).toBe('5-10%');
    expect(input.score).toMatchObject({ last: 7, h24: [6.65, 7, 7.56] });
    const stored = (await readExplanation(deps.table, R1, 'g6.xlarge'))!;
    expect(stored).toMatchObject({ madeAt: NOW, basedOn: ASOF, recommendedAz: `${R1}a` });
    expect((await explanationHistory(deps.table, R1, 'g6.xlarge')).map((e) => [e.basedOn, e.lowestNowAz])).toEqual([[ASOF, `${R1}a`]]);
    expect(await usedToday(deps)).toBe(2);
    expect(deps.logs).toContainEqual(expect.objectContaining({ job: 'forecast', explain: 'made', region: R1, type: 'g6.xlarge' }));
  });
  it('does not call again on the same day, and calls again the next day', async () => {
    const { deps, explained } = setup();
    await seed(deps);
    await runForecast(deps, { config: CONFIG });
    deps.clock.now = NOW + 13 * HOUR; // 23:25, after the cache time of a visitor's explanation
    await runForecast(deps, { config: CONFIG });
    expect(explained).toHaveLength(2);
    deps.clock.now = NOW + 14 * HOUR; // 00:25 the next day
    await runForecast(deps, { config: CONFIG });
    expect(explained).toHaveLength(4);
    expect(await explanationHistory(deps.table, R1, 'g6.xlarge')).toHaveLength(2);
  });
  it('makes its own explanation on a day a visitor already made one the day before', async () => {
    const { deps, explained } = setup({ now: Date.UTC(2026, 11, 22, 0, 25, 0) / 1000 });
    const now = deps.now();
    await seed(deps, WORLD, { at: gridEnd(now) });
    await writeExplanation(deps.table, R1, 'g6.xlarge', {
      madeAt: now - 2 * HOUR, basedOn: gridEnd(now) - 2 * HOUR, recommendedAz: `${R1}b`, confidence: 'low',
      summary: { ko: '추정', en: 'estimate' }, rationale: { ko: '추정', en: 'estimate' }, lowestNowAz: `${R1}a`,
    });
    await runForecast(deps, { config: CONFIG });
    expect(explained.map((i) => i.type)).toEqual(['g6.xlarge', 'g6e.xlarge']);
    expect((await readExplanation(deps.table, R1, 'g6.xlarge'))!.madeAt).toBe(now);
  });
  it('skips a pair without a forecast and says so in the log', async () => {
    const { deps, explained } = setup();
    await seed(deps);
    const config: ForecastConfig = { ...CONFIG, explain: [{ type: 'p5.48xlarge', region: R1 }, { type: 'g6e.xlarge', region: R2 }, { type: 'g6.xlarge', region: 'us-west-2' }] };
    await runForecast(deps, { config });
    expect(explained.map((i) => i.type)).toEqual(['g6e.xlarge']);
    expect(deps.logs).toContainEqual({ job: 'forecast', explain: 'no-forecast', region: R1, type: 'p5.48xlarge' });
    expect(deps.logs).toContainEqual({ job: 'forecast', explain: 'no-forecast', region: 'us-west-2', type: 'g6.xlarge' });
  });
  it('does not fail the run when the explainer fails, and tries again in the next run', async () => {
    const results: ExplainResult[] = [{ ok: false, reason: 'refusal', billed: true }, { ok: false, reason: 'api', billed: false }];
    let calls = 0;
    const fixed = fixedExplainer();
    const explainer: Explainer = { explain: async (input) => results[calls++] ?? fixed.explain(input) };
    const { deps } = setup({ explainer });
    await seed(deps);
    const result = await runForecast(deps, { config: CONFIG });
    expect(result.count).toBe(10);
    expect(calls).toBe(2);
    expect(await readExplanation(deps.table, R1, 'g6.xlarge')).toBeNull();
    expect(deps.logs).toContainEqual({ job: 'forecast', explain: 'failed', region: R1, type: 'g6.xlarge', reason: 'refusal' });
    expect(deps.logs).toContainEqual({ job: 'forecast', explain: 'failed', region: R2, type: 'g6e.xlarge', reason: 'api' });
    // the refusal was billed and stays counted; the call that never left is given back
    expect(await usedToday(deps)).toBe(1);
    deps.clock.now = NOW + HOUR;
    await runForecast(deps, { config: CONFIG });
    expect(calls).toBe(4);
    expect((await readExplanation(deps.table, R1, 'g6.xlarge'))!.madeAt).toBe(NOW + HOUR);
  });
  const attemptsLog = (deps: FakeDeps, region: string, type: string) =>
    deps.logs.filter((l) => (l as { explain?: string }).explain === 'attempts-used' && (l as { region?: string }).region === region && (l as { type?: string }).type === type);
  /** an explainer that counts its calls per pair and answers each with `result` */
  const counting = (result: ExplainResult): Explainer & { calls: Map<string, number> } => {
    const calls = new Map<string, number>();
    return {
      calls,
      explain: async (input) => {
        calls.set(pairKey(input.region, input.type), (calls.get(pairKey(input.region, input.type)) ?? 0) + 1);
        return result;
      },
    };
  };

  it('calls for a pair whose call was sent and failed a check at most twice a UTC day, in runs that share nothing but the table', async () => {
    const explainer = counting({ ok: false, reason: 'digits', billed: true });
    const { deps } = setup({ explainer });
    await seed(deps);
    for (const hours of [0, 1, 2, 3]) {
      deps.clock.now = NOW + hours * HOUR;
      await runForecast(deps, { config: CONFIG });
    }
    expect([...explainer.calls]).toEqual([[pairKey(R1, 'g6.xlarge'), 2], [pairKey(R2, 'g6e.xlarge'), 2]]);
    expect(attemptsLog(deps, R1, 'g6.xlarge')).toEqual([
      { job: 'forecast', explain: 'attempts-used', region: R1, type: 'g6.xlarge', attempts: 2 },
      { job: 'forecast', explain: 'attempts-used', region: R1, type: 'g6.xlarge', attempts: 2 },
    ]);
    // every call was sent: the day's count holds all four
    expect(await usedToday(deps)).toBe(4);
    // the next UTC day starts at 0 again
    deps.clock.now = NOW + 14 * HOUR;
    await runForecast(deps, { config: CONFIG });
    expect([...explainer.calls.values()]).toEqual([3, 3]);
  });
  it('does not count a call that failed before it was sent', async () => {
    const explainer = counting({ ok: false, reason: 'api', billed: false });
    const { deps } = setup({ explainer });
    await seed(deps);
    for (const hours of [0, 1, 2, 3]) {
      deps.clock.now = NOW + hours * HOUR;
      await runForecast(deps, { config: CONFIG });
    }
    expect([...explainer.calls.values()]).toEqual([4, 4]);
    expect(attemptsLog(deps, R1, 'g6.xlarge')).toEqual([]);
    expect(await usedToday(deps)).toBe(0);
  });
  it('counts a call whose explainer threw after it was given the input: the request may have left', async () => {
    let calls = 0;
    const { deps } = setup({ explainer: { explain: async () => { calls += 1; throw new Error('socket hang up'); } } });
    await seed(deps);
    for (const hours of [0, 1, 2]) {
      deps.clock.now = NOW + hours * HOUR;
      await runForecast(deps, { config: CONFIG });
    }
    expect(calls).toBe(4);
    expect(attemptsLog(deps, R2, 'g6e.xlarge')).toHaveLength(1);
  });
  it('does not fail the run when the explainer throws', async () => {
    const { deps } = setup({ explainer: { explain: async () => { throw new Error('FORECAST_EFFORT must be low, medium or high'); } } });
    await seed(deps);
    expect((await runForecast(deps, { config: CONFIG })).count).toBe(10);
    expect(deps.logs).toContainEqual(expect.objectContaining({ job: 'forecast', explain: 'error', region: R1, type: 'g6.xlarge' }));
  });
  it('does not call the explainer at the daily limit', async () => {
    const { deps, explained } = setup({ explainPerDay: 1 });
    await seed(deps);
    await runForecast(deps, { config: CONFIG });
    expect(explained.map((i) => i.type)).toEqual(['g6.xlarge']);
    expect(deps.logs).toContainEqual({ job: 'forecast', explain: 'limit-day', region: R2, type: 'g6e.xlarge' });
    expect(await usedToday(deps)).toBe(1);
  });
  it('does not explain a region whose forecast failed in this run', async () => {
    const { deps, explained } = setup({ engine: fakeEngine({ fail: (series) => (series.some((s) => s.id.startsWith(`p|${R2}|`)) ? 'failed' : null) }) });
    await seed(deps);
    await expect(runForecast(deps, { config: CONFIG })).rejects.toThrow();
    expect(explained.map((i) => i.type)).toEqual(['g6.xlarge']);
    expect(deps.logs).toContainEqual({ job: 'forecast', explain: 'no-forecast', region: R2, type: 'g6e.xlarge' });
  });
  /** Two earlier explanations of one pair of the list, and a price that moved for six hours a day and a half ago. */
  async function seedAdvice(deps: FakeDeps): Promise<void> {
    await seed(deps, WORLD, { days: 20 });
    const text = { confidence: 'medium' as const, summary: { ko: '추정', en: 'estimate' }, rationale: { ko: '추정', en: 'estimate' } };
    // made 8 days ago: recommended b, a was the cheapest then. 7 days later b is the cheapest.
    await writeExplanation(deps.table, R1, 'g6.xlarge', { ...text, madeAt: ASOF - 8 * DAY + 60, basedOn: ASOF - 8 * DAY, recommendedAz: `${R1}b`, lowestNowAz: `${R1}a` });
    // made 2 days ago: recommended a, which was the cheapest then and a day later
    await writeExplanation(deps.table, R1, 'g6.xlarge', { ...text, madeAt: ASOF - 2 * DAY + 60, basedOn: ASOF - 2 * DAY, recommendedAz: `${R1}a`, lowestNowAz: `${R1}a` });
    await addPrice(deps, R1, 'g6.xlarge', 'b', [[ASOF - 36 * HOUR, 0.25], [ASOF - 30 * HOUR, 0.33]]);
  }

  it('counts how often the recommended AZ of the list was the cheapest', async () => {
    const { deps } = setup();
    await seedAdvice(deps);
    await runForecast(deps, { config: CONFIG });
    const file = (await readJsonGz<AccuracyFile>(deps.objects, FORECAST_ACCURACY_KEY))!;
    // 24 hours: the first explanation's target was 7 days ago (a 0.2945, b 0.3135: b missed, a hit); the second one's a day ago (both hit)
    expect(file.advice['24h']).toEqual({ n: 2, hits: 1, baseHits: 2 });
    // 7 days: only the first is due; a day ago b was 0.25 for six hours, then 0.33 again: a 0.31 is the cheapest at the target
    expect(file.advice['7d']).toEqual({ n: 1, hits: 0, baseHits: 1 });
  });
  it('keeps the earlier count of the recommendations when a Region of the list could not be read', async () => {
    const { deps } = setup();
    await seedAdvice(deps);
    await runForecast(deps, { config: CONFIG });
    const first = (await readJsonGz<AccuracyFile>(deps.objects, FORECAST_ACCURACY_KEY))!;
    // the next day the table refuses the reads of one Region, and the other Region gets its 24-hour comparison
    const queryDays = deps.table.queryDays.bind(deps.table);
    deps.table.queryDays = async (pk, fromDay, toDay) => {
      if (pk.includes(R1)) throw new Error('throttled');
      return queryDays(pk, fromDay, toDay);
    };
    deps.clock.now = NOW + DAY;
    await expect(runForecast(deps, { config: CONFIG })).rejects.toThrow(`forecast: ${R1}`);
    const file = (await readJsonGz<AccuracyFile>(deps.objects, FORECAST_ACCURACY_KEY))!;
    expect(file.builtAt).toBe(NOW + DAY);
    // counted from the other Region alone, the recommendations of the failed Region would be gone
    expect(file.advice).toEqual(first.advice);
  });
});
