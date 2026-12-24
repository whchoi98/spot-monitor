import { gunzipSync } from 'node:zlib';
import {
  LIST_ATTEMPTS_PER_DAY, buildExplainInput, buildSummary, createLimits, explanationHistory, listAttempts, noteListAttempt, readExplanation, runExplain,
} from '@spot-monitor/forecast';
import {
  CONTEXT_STEPS, DAY_SEC, FORECAST_HORIZONS, GRID_SEC, HORIZON_STEPS, REGION_SCORE_KEY, accuracyOf, baselines, clipPrice, clipScore, configKey, dayKey, emptyCell,
  gridEnd, gridSample, pairKey, priceSeriesId, priceStats, scoreSeriesId, storedSeries, valueAt,
} from '@spot-monitor/shared';
import type {
  AccuracyFile, AdviceCell, AzStatus, EvalDay, Horizon, InstanceCatalog, RegionForecast, RegionSnapshot, SeriesPoint, SkipReason, StoredSeries,
} from '@spot-monitor/shared';
import {
  FORECAST_ACCURACY_KEY, FORECAST_BACKTEST_KEY, INSTANCE_CATALOG_KEY, forecastEvalKey, forecastHistoryKey, forecastLatestKey, priceSeriesPk, readJsonGz,
  scoreSeriesPk, snapshotKey, writeJsonGz,
} from '@spot-monitor/store';
import type { ObjectStore } from '@spot-monitor/store';
import type { Deps } from '../deps.js';
import { predictAll } from '../forecast/engine.js';
import type { EngineSeries } from '../forecast/engine.js';
import { BACKTEST_CUT_SEC, adviceCells, backtestSeries, dueSamples, mergeEvalDay, rollup } from '../forecast/evaluate.js';
import type { Sample } from '../forecast/evaluate.js';
import { priceTargets, readPoints, scoreTargets } from '../forecast/input.js';
import { FORECAST_CONFIG } from '../forecastConfig.js';
import type { ForecastConfig } from '../forecastConfig.js';
import { errorText } from '../runJob.js';
import type { JobResult } from '../runJob.js';
import { mapLimit } from '../util.js';

// The forecast job. Every run reads the price series (per AZ) and the score series (per Region)
// of each Region, sends their hourly grids to the model and writes what it answers as one object
// per Region. A Region whose requests fail keeps its earlier object and fails the run at its end,
// after the other Regions were written. Once a day a run also leaves a copy of each object,
// compares the copies of earlier days with what happened since, and makes the explanations of
// the daily list. Every number it writes is an estimate.

/** Series read from the table at once. */
const READERS = 16;
/** Days of compared forecasts the error sums are built from. */
const ACCURACY_DAYS = 90;
/**
 * Which copies are compared with what happened: the 24 hours of the copies of the last three
 * days and the 7 days of the copies seven to nine days back. Days without a run in between lose
 * nothing; a copy that is older than that is not compared any more.
 */
const EVAL_WINDOWS: ReadonlyArray<{ horizon: Horizon; daysBack: readonly number[] }> = [
  { horizon: '24h', daysBack: [1, 2, 3] },
  { horizon: '7d', daysBack: [7, 8, 9] },
];

type Base = { last: number; avg7: number };
type Add = { kind: 'price' | 'score'; key: string; horizon: Horizon; sample: Sample; backtest?: boolean };
type PriceTarget = ReturnType<typeof priceTargets>[number];
type ScoreTarget = ReturnType<typeof scoreTargets>[number];

interface Run {
  deps: Deps;
  config: ForecastConfig;
  catalog: InstanceCatalog;
  now: number;
  /** the forecast time: the full hour the histories end at */
  asOf: number;
  model: string;
  isGpu(type: string): boolean;
  /** whether the type is in the daily list of the Region */
  listed(region: string, type: string): boolean;
}

/** One series of a Region after its history was read: sent to the model, left out, or kept from the earlier object. */
interface Slot<T> {
  target: T;
  id: string;
  send?: { series: EngineSeries; base: Base };
  skip?: SkipReason;
  carry?: StoredSeries;
  /** what earlier forecasts of the series missed by, for the day of each copy */
  samples: Array<{ day: string; madeAt: number; add: Add }>;
}

interface RegionRead {
  snapshot: RegionSnapshot;
  prices: Array<Slot<PriceTarget>>;
  scores: Array<Slot<ScoreTarget>>;
  /** the stored points of the price series of the list types, by type and AZ */
  kept: Map<string, Map<string, SeriesPoint[]>>;
}

/** A value the model can read: a number that is not negative. */
const usable = (v: number): boolean => Number.isFinite(v) && v >= 0;

const elapsedSec = (startedMs: number): number => Math.round((Date.now() - startedMs) / 1000);

/** The run a general type is forecast in when they are spread over `groups` runs: FNV-1a of its name, so it does not move. */
function groupOf(type: string, groups: number): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < type.length; i += 1) h = Math.imul(h ^ type.charCodeAt(i), 0x01000193);
  return (h >>> 0) % groups;
}

/** A gzip JSON object with the time it was written, which is NaN when the object does not say. */
async function readStamped<T>(objects: ObjectStore, key: string): Promise<{ value: T; builtAt: number } | null> {
  const res = await objects.get(key);
  if (res.status !== 'ok') return null;
  return { value: JSON.parse(gunzipSync(res.body).toString('utf8')) as T, builtAt: Number(res.metadata['built-at']) };
}

/** Whether the samples of a Region and horizon are in the object of a day already. */
function isDone(day: EvalDay | null, region: string, horizon: Horizon): boolean {
  if (!day) return false;
  const prefix = `${region}|`;
  for (const cells of [day.price, day.score]) {
    for (const key in cells) if (key.startsWith(prefix) && cells[key]?.[horizon]) return true;
  }
  return false;
}

/** The copies of earlier days of a Region whose target time has passed and that were not compared yet. */
async function dueCopies(
  run: Run,
  region: string,
  evalDays: Map<string, EvalDay | null>,
): Promise<Array<{ day: string; horizon: Horizon; copy: RegionForecast }>> {
  const out: Array<{ day: string; horizon: Horizon; copy: RegionForecast }> = [];
  for (const { horizon, daysBack } of EVAL_WINDOWS) {
    for (const back of daysBack) {
      const day = dayKey(run.now - back * DAY_SEC);
      if (isDone(evalDays.get(day) ?? null, region, horizon)) continue;
      const copy = await readJsonGz<RegionForecast>(run.deps.objects, forecastHistoryKey(day, region));
      if (copy && copy.generatedAt + HORIZON_STEPS[horizon] * GRID_SEC <= run.asOf) out.push({ day, horizon, copy });
    }
  }
  return out;
}

/**
 * Reads one series and decides what happens to it. The stored points are read only when they
 * are needed: for a forecast, for a comparison with an earlier copy, or to be kept.
 */
async function readSlot<T>(
  run: Run,
  o: {
    target: T;
    id: string;
    pk: string;
    /** the forecast of the earlier object to keep instead of making one */
    carry: StoredSeries | undefined;
    /** the copies to compare, with what each holds of this series */
    due: Array<{ day: string; horizon: Horizon; madeAt: number; stored: StoredSeries | undefined }>;
    sampleOf: { kind: 'price' | 'score'; key: string };
    /** the Spot price now of a price series: its value over the whole window when no point is stored */
    flat?: number | undefined;
    keep?(points: SeriesPoint[]): void;
  },
): Promise<Slot<T>> {
  const slot: Slot<T> = { target: o.target, id: o.id, samples: [] };
  const compare = o.due.filter((d) => d.stored !== undefined);
  if (o.carry && compare.length === 0 && !o.keep) return { ...slot, carry: o.carry };

  const stored = await readPoints(run.deps.table, o.pk, run.asOf);
  // A price is stored only when it changes and a day item expires after 90 days, so a price that
  // has not changed since has no point left. It is not a short history: the price now is the
  // price of the whole window.
  const points: SeriesPoint[] = stored.length === 0 && o.flat !== undefined ? [[run.asOf - (CONTEXT_STEPS - 1) * GRID_SEC, o.flat]] : stored;
  o.keep?.(points);
  for (const d of compare) {
    const stored = d.stored as StoredSeries;
    // one horizon of a copy is compared at a time; a value the copy carried over has its own forecast time
    for (const s of dueSamples(points, stored, stored.at ?? d.madeAt, run.asOf, (h) => h !== d.horizon)) {
      slot.samples.push({ day: d.day, madeAt: d.madeAt, add: { ...o.sampleOf, horizon: s.horizon, sample: s.sample } });
    }
  }
  if (o.carry) return { ...slot, carry: o.carry };

  const values = gridSample(points, run.asOf);
  const base = baselines(points, run.asOf);
  if (!values || !base) return { ...slot, skip: 'short' };
  if (!values.every(usable)) return { ...slot, skip: 'value' };
  return { ...slot, send: { series: { id: o.id, start: run.asOf - (values.length - 1) * GRID_SEC, values }, base } };
}

/** Reads the series of a Region. Nothing is sent to the model here. */
async function readRegion(run: Run, region: string, evalDays: Map<string, EvalDay | null>): Promise<RegionRead> {
  const { deps, config, asOf } = run;
  const snapshot = await readJsonGz<RegionSnapshot>(deps.objects, snapshotKey(region));
  if (!snapshot) throw new Error('no snapshot');
  // The earlier object is read only to keep values of it, which a run that forecasts everything never does.
  const prev = config.generalGroups > 1 ? await readJsonGz<RegionForecast>(deps.objects, forecastLatestKey(region)) : null;
  const groupNow = Math.floor(asOf / GRID_SEC) % config.generalGroups;
  /**
   * The earlier forecast of a price series when this run does not make one: a general type that
   * is not in the daily list, whose run this is not, and whose earlier forecast came from the
   * same model less than one round of runs ago.
   */
  const carryOf = (type: string, old: StoredSeries | undefined): StoredSeries | undefined => {
    if (!prev || !old || prev.model !== run.model) return undefined;
    if (run.isGpu(type) || run.listed(region, type) || groupOf(type, config.generalGroups) === groupNow) return undefined;
    const at = old.at ?? prev.generatedAt;
    return at <= asOf && asOf - at < config.generalGroups * GRID_SEC ? { ...old, at } : undefined;
  };

  const due = await dueCopies(run, region, evalDays);
  const kept: RegionRead['kept'] = new Map();
  const priceList = priceTargets(snapshot);
  const spotNow = new Map<string, number>();
  for (const t of snapshot.types) {
    for (const az of t.azs) if (az.spot != null) spotNow.set(priceSeriesId(region, t.type, az.az), az.spot);
  }
  const prices = new Array<Slot<PriceTarget>>(priceList.length);
  await mapLimit(priceList.map((target, i) => ({ target, i })), READERS, async ({ target, i }) => {
    const { type, az } = target;
    const keep = (points: SeriesPoint[]): void => {
      let byAz = kept.get(type);
      if (!byAz) kept.set(type, (byAz = new Map()));
      byAz.set(az, points);
    };
    prices[i] = await readSlot(run, {
      target,
      id: priceSeriesId(region, type, az),
      pk: priceSeriesPk(region, type, az),
      carry: carryOf(type, prev?.prices[type]?.[az]),
      due: due.map((d) => ({ day: d.day, horizon: d.horizon, madeAt: d.copy.generatedAt, stored: d.copy.prices[type]?.[az] })),
      sampleOf: { kind: 'price', key: pairKey(region, type) },
      flat: spotNow.get(priceSeriesId(region, type, az)),
      ...(run.listed(region, type) ? { keep } : {}),
    });
  });

  // a score is forecast in every run
  const scoreList = scoreTargets(snapshot);
  const scores = new Array<Slot<ScoreTarget>>(scoreList.length);
  await mapLimit(scoreList.map((target, i) => ({ target, i })), READERS, async ({ target, i }) => {
    const { configId } = target;
    scores[i] = await readSlot(run, {
      target,
      id: scoreSeriesId(region, configId),
      pk: scoreSeriesPk(region, configId, REGION_SCORE_KEY),
      carry: undefined,
      due: due.map((d) => ({ day: d.day, horizon: d.horizon, madeAt: d.copy.generatedAt, stored: d.copy.scores[configId] })),
      sampleOf: { kind: 'score', key: configKey(region, configId) },
    });
  });
  return { snapshot, prices, scores, kept };
}

/**
 * Sends the series of a Region to the model, the prices and the scores in requests of their own,
 * and builds the object of the Region. A request that fails ends it: nothing is built.
 */
async function predictRegion(
  run: Run,
  region: string,
  read: RegionRead,
): Promise<{ object: RegionForecast; made: number; carried: number; requests: number; sent: number }> {
  const { deps, config } = run;
  const sent = <T>(slots: Array<Slot<T>>): EngineSeries[] => slots.flatMap((slot) => (slot.send ? [slot.send.series] : []));
  const priceAnswer = await predictAll(deps.engine, sent(read.prices), config.chunk);
  const scoreAnswer = await predictAll(deps.engine, sent(read.scores), config.chunk);

  const object: RegionForecast = { region, generatedAt: run.asOf, model: run.model, prices: {}, scores: {}, skipped: {} };
  let made = 0;
  let carried = 0;
  const settle = <T>(slot: Slot<T>, rows: Map<string, number[][]>, clip: (v: number) => number): StoredSeries | null => {
    if (slot.carry) {
      carried += 1;
      return slot.carry;
    }
    if (!slot.send) {
      object.skipped[slot.id] = slot.skip ?? 'short';
      return null;
    }
    const answer = rows.get(slot.id);
    const stored = answer ? storedSeries({ steps: slot.send.series.values.length, base: slot.send.base, rows: answer, clip }) : null;
    if (!stored) {
      object.skipped[slot.id] = answer ? 'value' : 'engine';
      return null;
    }
    made += 1;
    return stored;
  };
  for (const slot of read.prices) {
    const stored = settle(slot, priceAnswer.rows, (v) => clipPrice(v, slot.target.od));
    if (stored) (object.prices[slot.target.type] ??= {})[slot.target.az] = stored;
  }
  for (const slot of read.scores) {
    const stored = settle(slot, scoreAnswer.rows, clipScore);
    if (stored) object.scores[slot.target.configId] = stored;
  }
  return { object, made, carried, requests: priceAnswer.requests + scoreAnswer.requests, sent: sent(read.prices).length + sent(read.scores).length };
}

/**
 * The backtest of the price series of a Region: what the model forecasts from the history as it
 * was BACKTEST_CUT_SEC ago, compared with what the prices did since. The model is given nothing
 * from after the cut. The history is the 90 days a forecast reads, so it reaches 83 days back
 * from the cut at most.
 */
async function backtestRegion(run: Run, region: string): Promise<{ add: Add[]; made: number; requests: number; left: Record<SkipReason, number> }> {
  const { deps, config, asOf } = run;
  const snapshot = await readJsonGz<RegionSnapshot>(deps.objects, snapshotKey(region));
  if (!snapshot) throw new Error('no snapshot');
  const targets = priceTargets(snapshot);
  type BackSlot = { series: EngineSeries; base: Base; cut: number; actual: SeriesPoint[] } | SkipReason;
  const slots = new Array<BackSlot>(targets.length);
  await mapLimit(targets.map((target, i) => ({ target, i })), READERS, async ({ target, i }) => {
    const points = await readPoints(deps.table, priceSeriesPk(region, target.type, target.az), asOf);
    const back = backtestSeries(points, asOf);
    if (!back) {
      slots[i] = 'short';
      return;
    }
    if (!back.values.every(usable)) {
      slots[i] = 'value';
      return;
    }
    // Of what came after the cut, only the values in effect at the two target times are kept: as two points.
    const actual: SeriesPoint[] = [];
    for (const horizon of FORECAST_HORIZONS) {
      const targetAt = back.cut + HORIZON_STEPS[horizon] * GRID_SEC;
      const value = targetAt <= asOf ? valueAt(points, targetAt) : null;
      if (value !== null) actual.push([targetAt, value]);
    }
    const id = priceSeriesId(region, target.type, target.az);
    slots[i] = { series: { id, start: back.cut - (back.values.length - 1) * GRID_SEC, values: back.values }, base: back.base, cut: back.cut, actual };
  });

  const answer = await predictAll(deps.engine, slots.flatMap((slot) => (typeof slot === 'string' ? [] : [slot.series])), config.chunk);
  const left: Record<SkipReason, number> = { short: 0, value: 0, engine: 0 };
  const add: Add[] = [];
  let made = 0;
  slots.forEach((slot, i) => {
    if (typeof slot === 'string') {
      left[slot] += 1;
      return;
    }
    const target = targets[i] as PriceTarget;
    const rows = answer.rows.get(slot.series.id);
    const stored = rows ? storedSeries({ steps: slot.series.values.length, base: slot.base, rows, clip: (v) => clipPrice(v, target.od) }) : null;
    if (!stored) {
      left[rows ? 'value' : 'engine'] += 1;
      return;
    }
    made += 1;
    for (const s of dueSamples(slot.actual, stored, slot.cut, asOf, () => false)) {
      add.push({ kind: 'price', key: pairKey(region, target.type), horizon: s.horizon, sample: s.sample, backtest: true });
    }
  });
  return { add, made, requests: answer.requests, left };
}

const typeOfPair = (key: string): string => key.slice(key.indexOf('|') + 1);

/** The backtest of every Region. Its object is written only when no Region failed, so a run after a failure does it again. */
async function runBacktest(run: Run): Promise<{ day: EvalDay | null; made: number; failures: string[] }> {
  const { deps, now } = run;
  const add: Add[] = [];
  const failures: string[] = [];
  let made = 0;
  let requests = 0;
  const started = Date.now();
  for (const region of deps.regions) {
    const regionStarted = Date.now();
    try {
      const result = await backtestRegion(run, region);
      for (const a of result.add) add.push(a);
      made += result.made;
      requests += result.requests;
      deps.log({ job: 'forecast', backtest: region, ok: true, count: result.made, left: result.left, requests: result.requests, sec: elapsedSec(regionStarted) });
    } catch (err) {
      failures.push(`forecast: backtest: ${region}: ${errorText(err)}`);
      deps.log({ job: 'forecast', backtest: region, ok: false, err: errorText(err) });
    }
  }
  if (failures.length > 0) return { day: null, made, failures };

  const day = mergeEvalDay(null, gridEnd(run.asOf - BACKTEST_CUT_SEC), add);
  await writeJsonGz(deps.objects, FORECAST_BACKTEST_KEY, day, { 'built-at': String(now) });
  const sums = rollup([], day, (key) => run.isGpu(typeOfPair(key)), now);
  const errors = (cells: AccuracyFile['price']['gpu']) => FORECAST_HORIZONS.map((horizon) => accuracyOf(cells[horizon] ?? emptyCell(), horizon, 'group'));
  deps.log({ job: 'forecast', backtest: 'all', ok: true, count: made, requests, sec: elapsedSec(started), gpu: errors(sums.price.gpu), general: errors(sums.price.general) });
  return { day, made, failures };
}

/** The AZ of a type with the lowest Spot price now; among equals the first by name. */
function lowestNow(azs: AzStatus[]): string {
  let best: AzStatus | null = null;
  for (const az of azs) {
    if (az.spot == null) continue;
    if (!best || az.spot < (best.spot as number) || (az.spot === best.spot && az.az < best.az)) best = az;
  }
  return best?.az ?? '';
}

/**
 * The error sums the screen reads: of the compared copies of the last ACCURACY_DAYS days and
 * the backtest, and how often the AZ an explanation of the daily list recommended was the
 * cheapest. When a Region of the list could not be read in this run, the earlier count of the
 * recommendations is kept as it was.
 */
async function buildAccuracy(
  run: Run,
  o: { evalDays: Map<string, EvalDay | null>; backtest: EvalDay | null; reads: Map<string, Pick<RegionRead, 'snapshot' | 'kept'>>; previous: AccuracyFile | null },
): Promise<AccuracyFile> {
  const { deps, config, now, asOf } = run;
  const dayKeys = Array.from({ length: ACCURACY_DAYS }, (_, i) => dayKey(now - (i + 1) * DAY_SEC));
  const days = new Array<EvalDay | null>(dayKeys.length).fill(null);
  await mapLimit(dayKeys.map((day, i) => ({ day, i })), 8, async ({ day, i }) => {
    days[i] = o.evalDays.has(day) ? (o.evalDays.get(day) ?? null) : await readJsonGz<EvalDay>(deps.objects, forecastEvalKey(day));
  });
  const file = rollup(days.filter((day): day is EvalDay => day !== null), o.backtest, (key) => run.isGpu(typeOfPair(key)), now);

  const advice: Partial<Record<Horizon, AdviceCell>> = {};
  let complete = true;
  for (const { region, type } of config.explain) {
    if (!deps.regions.includes(region)) continue;
    const read = o.reads.get(region);
    if (!read) {
      complete = false;
      continue;
    }
    const byAz = read.kept.get(type);
    if (!byAz) continue;
    const items = await explanationHistory(deps.table, region, type);
    // the AZs that have a price now are the ones a recommendation chooses from
    const cells = adviceCells(items, (az, t) => valueAt(byAz.get(az) ?? [], t), [...byAz.keys()].sort(), asOf);
    for (const horizon of FORECAST_HORIZONS) {
      const cell = cells[horizon];
      if (!cell) continue;
      const sum = (advice[horizon] ??= { n: 0, hits: 0, baseHits: 0 });
      sum.n += cell.n;
      sum.hits += cell.hits;
      sum.baseHits += cell.baseHits;
    }
  }
  file.advice = complete || !o.previous ? advice : o.previous.advice;
  return file;
}

/**
 * The explanations of the daily list: one a UTC day for each pair, from the forecast this run
 * wrote. A pair that has one made today is left alone. A call that fails does not fail the run:
 * the pair is tried again in the next run. A call that was sent and stored nothing (a refusal, an
 * answer that failed a check) is counted in the table, and after LIST_ATTEMPTS_PER_DAY of them the
 * pair is left alone until the next UTC day; a call that failed before it was sent is not counted.
 */
async function explainList(
  run: Run,
  o: { written: Map<string, RegionForecast>; reads: Map<string, Pick<RegionRead, 'snapshot' | 'kept'>>; accuracy: AccuracyFile | null },
): Promise<void> {
  const { deps, config, now, asOf } = run;
  const limits = createLimits({ table: deps.table, now: () => deps.now(), perDay: deps.explainPerDay, perVisitorHour: 0 });
  for (const { region, type } of config.explain) {
    const say = (explain: string, more: object = {}): void => deps.log({ job: 'forecast', explain, region, type, ...more });
    const object = o.written.get(region);
    const read = o.reads.get(region);
    const status = read?.snapshot.types.find((t) => t.type === type);
    if (!object || !read || !status || !object.prices[type]) {
      say('no-forecast');
      continue;
    }
    // whether the explainer was given the input: after that the request may have left
    let asked = false;
    try {
      const current = await readExplanation(deps.table, region, type);
      if (current && dayKey(current.madeAt) === dayKey(now)) continue;
      const attempts = await listAttempts(deps.table, now, region, type);
      if (attempts >= LIST_ATTEMPTS_PER_DAY) {
        say('attempts-used', { attempts });
        continue;
      }
      const outcome = await runExplain(
        // an explanation a visitor asked for on an earlier day does not stand in for the one of today
        { table: deps.table, explainer: deps.explainer, limits, now: () => deps.now(), cacheSec: 0 },
        {
          type,
          region,
          visitor: null,
          basedOn: object.generatedAt,
          lowestNowAz: lowestNow(status.azs),
          input: async () => {
            const spec = run.catalog.specs[type];
            if (!spec) throw new Error(`the catalog has no ${type}`);
            const summary = buildSummary({
              type, region, forecast: object, status, scoreConfigs: read.snapshot.scoreConfigs, accuracy: o.accuracy, gpu: run.isGpu(type), explanation: null,
            });
            const stats = Object.fromEntries([...(read.kept.get(type) ?? [])].map(([az, points]) => [az, priceStats(points, asOf)]));
            const input = buildExplainInput({ summary, spec, onDemand: status.od, interruption: status.interruption, stats });
            asked = true;
            return input;
          },
        },
      );
      if (outcome.made) say('made', { input: outcome.usage?.input ?? 0, output: outcome.usage?.output ?? 0 });
      else if (outcome.refused === 'failed') {
        if (outcome.billed !== false) await noteListAttempt(deps.table, now, region, type);
        say('failed', { reason: outcome.failure });
      } else if (outcome.refused) say(outcome.refused);
    } catch (err) {
      if (asked) await noteListAttempt(deps.table, now, region, type).catch(() => undefined);
      say('error', { err: errorText(err) });
    }
  }
}

/**
 * Runs the forecast of every Region. `count` is the number of series this run wrote a forecast
 * of. With `backtestOnly` it does the backtest and nothing else, also when there is one already,
 * and `count` is the number of series the backtest forecast. However the run ends, it tells the
 * serving server that it can go: the server has a GPU and runs only for this job.
 */
export async function runForecast(deps: Deps, o: { config?: ForecastConfig; backtestOnly?: boolean } = {}): Promise<JobResult> {
  try {
    return await forecastRegions(deps, o);
  } finally {
    await deps.engine.finish();
  }
}

async function forecastRegions(deps: Deps, o: { config?: ForecastConfig; backtestOnly?: boolean }): Promise<JobResult> {
  const config = o.config ?? FORECAST_CONFIG;
  const now = deps.now();
  const catalog = await readJsonGz<InstanceCatalog>(deps.objects, INSTANCE_CATALOG_KEY);
  if (!catalog) throw new Error('forecast: catalog: there is no instance catalog');
  let model: string;
  try {
    model = (await deps.engine.start()).model;
  } catch (err) {
    throw new Error(`forecast: engine: ${errorText(err)}`);
  }
  const list = new Set(config.explain.map((pair) => pairKey(pair.region, pair.type)));
  const run: Run = {
    deps, config, catalog, now, asOf: gridEnd(now), model,
    isGpu: (type) => catalog.specs[type]?.gpu != null,
    listed: (region, type) => list.has(pairKey(region, type)),
  };

  if (o.backtestOnly) {
    const back = await runBacktest(run);
    if (back.failures.length > 0) throw new Error(back.failures.join('; '));
    return { count: back.made };
  }

  // the objects of the days whose copies may be due, read once for all Regions
  const evalDays = new Map<string, EvalDay | null>();
  for (const { daysBack } of EVAL_WINDOWS) {
    for (const back of daysBack) {
      const day = dayKey(now - back * DAY_SEC);
      evalDays.set(day, await readJsonGz<EvalDay>(deps.objects, forecastEvalKey(day)));
    }
  }

  const failures: string[] = [];
  const reads = new Map<string, Pick<RegionRead, 'snapshot' | 'kept'>>();
  const written = new Map<string, RegionForecast>();
  const adds = new Map<string, { madeAt: number; add: Add[] }>();
  let count = 0;
  // one Region after the other: the serving server answers one request at a time
  for (const region of deps.regions) {
    const started = Date.now();
    try {
      const read = await readRegion(run, region, evalDays);
      reads.set(region, { snapshot: read.snapshot, kept: read.kept });
      for (const slot of [...read.prices, ...read.scores]) {
        for (const s of slot.samples) {
          let day = adds.get(s.day);
          if (!day) adds.set(s.day, (day = { madeAt: s.madeAt, add: [] }));
          day.add.push(s.add);
        }
      }
      const { object, made, carried, requests, sent } = await predictRegion(run, region, read);
      // A server that answers and refuses or leaves out every series gives an object without a
      // forecast: the earlier object is worth more, and the run must not look like a good one.
      if (sent > 0 && made === 0) throw new Error(`the model made no forecast of the ${sent} series it was sent`);
      await writeJsonGz(deps.objects, forecastLatestKey(region), object, { 'built-at': String(now) });
      // the first run of a UTC day that wrote the Region leaves the copy later runs compare with what happened
      const copyKey = forecastHistoryKey(dayKey(now), region);
      if ((await deps.objects.get(copyKey)).status === 'missing') await writeJsonGz(deps.objects, copyKey, object, { 'built-at': String(now) });
      written.set(region, object);
      count += made;
      deps.log({ job: 'forecast', region, ok: true, count: made, carried, skipped: Object.keys(object.skipped).length, requests, sec: elapsedSec(started) });
    } catch (err) {
      failures.push(`forecast: ${region}: ${errorText(err)}`);
      deps.log({ job: 'forecast', region, ok: false, err: errorText(err) });
    }
  }

  // the one backtest, when there is none yet
  const storedBacktest = await readStamped<EvalDay>(deps.objects, FORECAST_BACKTEST_KEY);
  let backtest = storedBacktest?.value ?? null;
  let changed = false;
  if (!storedBacktest) {
    const back = await runBacktest(run);
    failures.push(...back.failures);
    backtest = back.day;
    changed = back.day !== null;
  }

  // That was the last forecast of the run. What follows needs no GPU, and the explanations take minutes.
  await deps.engine.finish();

  // what the copies of earlier days missed by; a cell that is there already stays as it is
  for (const [day, { madeAt, add }] of adds) {
    const prev = evalDays.get(day) ?? null;
    const next = mergeEvalDay(prev, madeAt, add);
    if (!add.some((a) => !prev?.[a.kind][a.key]?.[a.horizon] && next[a.kind][a.key]?.[a.horizon])) continue;
    await writeJsonGz(deps.objects, forecastEvalKey(day), next, { 'built-at': String(now) });
    evalDays.set(day, next);
    changed = true;
  }

  // the error sums are built again when a sample was added, or a backtest was done after they were built
  const storedAccuracy = await readStamped<AccuracyFile>(deps.objects, FORECAST_ACCURACY_KEY);
  let accuracy = storedAccuracy?.value ?? null;
  if (!accuracy || changed || (storedBacktest !== null && storedBacktest.builtAt > accuracy.builtAt)) {
    accuracy = await buildAccuracy(run, { evalDays, backtest, reads, previous: accuracy });
    await writeJsonGz(deps.objects, FORECAST_ACCURACY_KEY, accuracy, { 'built-at': String(now) });
  }

  await explainList(run, { written, reads, accuracy });

  if (failures.length > 0) throw new Error(failures.join('; '));
  return { count };
}
