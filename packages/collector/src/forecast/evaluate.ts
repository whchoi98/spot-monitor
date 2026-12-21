import {
  DAY_SEC, FORECAST_HORIZONS, GRID_SEC, HORIZON_STEPS, PATH_STEPS, addSample, adviceHit, baselines, emptyCell, gridEnd, gridSample, mergeCells, valueAt,
} from '@spot-monitor/shared';
import type { AccuracyFile, AdviceCell, EvalCell, EvalDay, Horizon, SeriesPoint, StoredSeries } from '@spot-monitor/shared';

// How the errors of the forecasts are counted. A forecast is compared with the value that was in
// effect at its target time, once that time has passed: nothing here reads a value from after the
// time a forecast was made to make it, and a sample is counted once.

/** The one backtest forecasts from this long before its run, so both horizons can be compared at once. */
export const BACKTEST_CUT_SEC = 604_800;
/** Days of evaluated forecasts the errors are read from. */
const ACCURACY_DAYS = 90;

/** The key of the price samples of a type in a region (all its AZs together). */
export const pairKey = (region: string, type: string): string => `${region}|${type}`;
/** The key of the score samples of a score configuration in a region. */
export const configKey = (region: string, configId: string): string => `${region}|${configId}`;

export type Sample = { actual: number; low: number; mid: number; high: number; last: number; avg7: number };

type Cells = Partial<Record<Horizon, EvalCell>>;

/**
 * The samples of a stored forecast made at `madeAt` whose target time has passed at `asOf` and
 * that are not done yet. The actual value is the one in effect at the target time: a change after
 * it is not seen, and a series without a value then gives no sample. Points are ascending by time.
 */
export function dueSamples(
  points: readonly SeriesPoint[],
  stored: StoredSeries,
  madeAt: number,
  asOf: number,
  done: (h: Horizon) => boolean,
): Array<{ horizon: Horizon; sample: Sample }> {
  const out: Array<{ horizon: Horizon; sample: Sample }> = [];
  for (const horizon of FORECAST_HORIZONS) {
    const target = madeAt + HORIZON_STEPS[horizon] * GRID_SEC;
    if (target > asOf || done(horizon)) continue;
    const row = stored.q[PATH_STEPS.indexOf(HORIZON_STEPS[horizon] as (typeof PATH_STEPS)[number])];
    const actual = valueAt(points, target);
    if (!row || actual === null) continue;
    out.push({ horizon, sample: { actual, low: row[0] as number, mid: row[1] as number, high: row[2] as number, last: stored.last, avg7: stored.avg7 } });
  }
  return out;
}

/**
 * What a forecast made BACKTEST_CUT_SEC before `asOf` would have read: the grid that ends at the
 * full hour of the cut and the two simple forecasts at that time. No point after the cut is used.
 * Null when the series has under MIN_STEPS hours before the cut.
 */
export function backtestSeries(points: readonly SeriesPoint[], asOf: number): { cut: number; values: number[]; base: { last: number; avg7: number } } | null {
  const cut = gridEnd(asOf - BACKTEST_CUT_SEC);
  const before = points.filter((p) => p[0] <= cut);
  const values = gridSample(before, cut);
  const base = baselines(before, cut);
  return values && base ? { cut, values, base } : null;
}

/**
 * The samples of the forecasts made on one day, with `add` put in. Samples of one series and
 * horizon go into one cell. A cell that is already there is left as it is, so a second run on
 * the same day counts nothing twice. `prev` is not changed.
 */
export function mergeEvalDay(
  prev: EvalDay | null,
  madeAt: number,
  add: Array<{ kind: 'price' | 'score'; key: string; horizon: Horizon; sample: Sample; backtest?: boolean }>,
): EvalDay {
  const day: EvalDay = { madeAt: prev?.madeAt ?? madeAt, price: { ...(prev?.price ?? {}) }, score: { ...(prev?.score ?? {}) } };
  const fresh = new Map<string, { kind: 'price' | 'score'; key: string; horizon: Horizon; cell: EvalCell }>();
  for (const a of add) {
    if (prev?.[a.kind][a.key]?.[a.horizon]) continue;
    const id = `${a.kind}\n${a.key}\n${a.horizon}`;
    let entry = fresh.get(id);
    if (!entry) {
      entry = { kind: a.kind, key: a.key, horizon: a.horizon, cell: emptyCell() };
      fresh.set(id, entry);
    }
    addSample(entry.cell, a.sample, a.backtest ?? false);
  }
  for (const { kind, key, horizon, cell } of fresh.values()) {
    if (cell.n === 0) continue;
    day[kind][key] = { ...(day[kind][key] ?? {}), [horizon]: cell };
  }
  return day;
}

function addCells(into: Cells, from: Cells): void {
  for (const horizon of FORECAST_HORIZONS) {
    const cell = from[horizon];
    if (cell) into[horizon] = mergeCells(into[horizon] ?? emptyCell(), cell);
  }
}

/**
 * The error sums the screen reads: per series (`own`) and per group, over the days of the last
 * ACCURACY_DAYS and the backtest. `isGpu` says which group the price samples of a pair key belong
 * to; the score samples have one group. `advice` is filled in by the job.
 */
export function rollup(days: EvalDay[], backtest: EvalDay | null, isGpu: (pairKey: string) => boolean, now: number): AccuracyFile {
  const file: AccuracyFile = { builtAt: now, price: { own: {}, gpu: {}, general: {} }, score: { own: {}, all: {} }, advice: {} };
  for (const day of [...days, ...(backtest ? [backtest] : [])]) {
    if (now - day.madeAt > ACCURACY_DAYS * DAY_SEC) continue;
    for (const [key, cells] of Object.entries(day.price)) {
      addCells((file.price.own[key] ??= {}), cells);
      addCells(isGpu(key) ? file.price.gpu : file.price.general, cells);
    }
    for (const [key, cells] of Object.entries(day.score)) {
      addCells((file.score.own[key] ??= {}), cells);
      addCells(file.score.all, cells);
    }
  }
  return file;
}

/**
 * How often the AZ an explanation recommended was within the tolerance of the lowest actual
 * price at the target time (`hits`), and how often the AZ that was lowest when the explanation
 * was made was (`baseHits`). `actualAt` gives the price of an AZ at a time; an item whose target
 * time is after `asOf`, or with an AZ of `azs` that had no price then, is not counted.
 */
export function adviceCells(
  items: Array<{ basedOn: number; recommendedAz: string; lowestNowAz: string }>,
  actualAt: (az: string, t: number) => number | null,
  azs: string[],
  asOf: number,
): Partial<Record<Horizon, AdviceCell>> {
  const out: Partial<Record<Horizon, AdviceCell>> = {};
  for (const item of items) {
    for (const horizon of FORECAST_HORIZONS) {
      const target = item.basedOn + HORIZON_STEPS[horizon] * GRID_SEC;
      if (target > asOf || azs.length === 0) continue;
      const actual: Record<string, number> = {};
      let complete = true;
      for (const az of azs) {
        const price = actualAt(az, target);
        if (price === null) { complete = false; break; }
        actual[az] = price;
      }
      if (!complete) continue;
      const cell = (out[horizon] ??= { n: 0, hits: 0, baseHits: 0 });
      cell.n += 1;
      if (adviceHit(actual, item.recommendedAz)) cell.hits += 1;
      if (adviceHit(actual, item.lowestNowAz)) cell.baseHits += 1;
    }
  }
  return out;
}
