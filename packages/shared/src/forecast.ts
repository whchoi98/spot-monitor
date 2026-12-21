import { DAY_SEC, WEEK_SEC, changePct, valueAt } from './change.js';
import type { SeriesPoint } from './types.js';

// The forecast of price and placement score: the hourly grid the model reads, what a forecast
// object stores, what the screen and the chatbot get, and how the errors are counted. Every
// number a forecast gives is an estimate. Times are epoch seconds, prices USD per hour.

/** One step of the grid: the model reads and forecasts hourly values. */
export const GRID_SEC = 3600;
/** The most history the model reads: 90 days of hours. */
export const CONTEXT_STEPS = 2160;
/** A series with fewer steps is not sent. */
export const MIN_STEPS = 5;
/** The forecast length: 7 days of hours. */
export const PREDICTION_STEPS = 168;
export const QUANTILES = [0.1, 0.5, 0.9] as const;
/** The forecast steps that are stored, in hours from the forecast time. */
export const PATH_STEPS = [6, 12, 24, 48, 72, 96, 120, 144, 168] as const;
export const FORECAST_HORIZONS = ['24h', '7d'] as const;
export type Horizon = (typeof FORECAST_HORIZONS)[number];
export const HORIZON_STEPS: Record<Horizon, number> = { '24h': 24, '7d': 168 };
/** Under this many days of history a forecast is shown as a reference only. */
export const REFERENCE_DAYS = 14;
/** A forecast older than this is shown as old. */
export const STALE_SEC = 10800;
/** A forecast price within this many percent of the price now has no direction. */
export const PRICE_BAND_PCT = 2;
/** Under this many samples of its own, a series is shown the error of its group. */
export const ACCURACY_MIN_SAMPLES = 20;
/** A recommended AZ counts as right when its price was within this many percent of the lowest. */
export const ADVICE_TOLERANCE_PCT = 0.5;

export type Direction = 'up' | 'flat' | 'down';
export type Confidence = 'high' | 'medium' | 'low';
/** Why a series has no forecast: too little history, values that cannot be used, or the model did not answer for it. */
export type SkipReason = 'short' | 'value' | 'engine';

export interface QuantilePoint {
  /** hours after the forecast time */
  step: number;
  low: number;
  mid: number;
  high: number;
}

export interface HorizonForecast {
  horizon: Horizon;
  targetAt: number;
  /** P10 */
  low: number;
  /** P50 */
  mid: number;
  /** P90 */
  high: number;
  direction: Direction;
}

export interface SeriesForecast {
  /** the value at the forecast time */
  last: number;
  /** the average of the 7 days before the forecast time */
  avg7: number;
  /** full days of history the model read */
  historyDays: number;
  horizons: HorizonForecast[];
  path: QuantilePoint[];
}

export interface AzForecast extends SeriesForecast {
  az: string;
  azId: string;
}

export interface ScoreForecast extends SeriesForecast {
  configId: string;
  kind: 'type' | 'family';
}

export interface ForecastExplanation {
  madeAt: number;
  /** the forecast time of the numbers the explanation was written from */
  basedOn: number;
  recommendedAz: string;
  confidence: Confidence;
  summary: { ko: string; en: string };
  rationale: { ko: string; en: string };
}

export interface ForecastAccuracy {
  horizon: Horizon;
  /** whose samples these are: the series itself or its group */
  scope: 'own' | 'group';
  n: number;
  /** how many of the samples come from the one backtest */
  backtestN: number;
  /** mean absolute error of P50 in percent of the actual value */
  mape: number;
  /** the same for "the value does not change" */
  mapePrev: number;
  /** the same for "the value is the average of the last 7 days" */
  mapeAvg7: number;
  /** share of actual values inside P10 to P90, 0 to 1; 0.8 is expected */
  hitRate: number;
}

/** The forecast of one type in one region, as the screen and the chatbot get it. */
export interface ForecastSummary {
  type: string;
  region: string;
  /** what the serving server calls its model, such as chronos-3-base@b65dbfd2 */
  model: string;
  /** the full hour the history ends at */
  generatedAt: number;
  /** by AZ; `lowestAz` is by the 24-hour median price */
  price: { azs: AzForecast[]; lowestAz: string; skipped: Array<{ az: string; reason: SkipReason }> } | null;
  /** of the region: a placement score has no AZ */
  score: ScoreForecast | null;
  scoreMissing: 'no-config' | SkipReason | null;
  explanation: ForecastExplanation | null;
  accuracy: { price: ForecastAccuracy[]; score: ForecastAccuracy[] };
}

/** One series in a forecast object. `q[i]` is [P10, P50, P90] at PATH_STEPS[i]. */
export interface StoredSeries {
  last: number;
  avg7: number;
  days: number;
  q: number[][];
  /** the forecast time of these values when they were carried over from an earlier run */
  at?: number;
}

/** The forecast object of a region. `prices` is keyed by type and then AZ name, `scores` by score configuration. */
export interface RegionForecast {
  region: string;
  generatedAt: number;
  model: string;
  prices: Record<string, Record<string, StoredSeries>>;
  scores: Record<string, StoredSeries>;
  /** series id -> why it has no forecast */
  skipped: Record<string, SkipReason>;
}

/** Sums over samples; the averages are read with accuracyOf. */
export interface EvalCell {
  n: number;
  ape: number;
  apePrev: number;
  apeAvg7: number;
  hits: number;
  /** how many of the samples come from the backtest */
  bt: number;
}

/** The samples of the forecasts made on one day, by series. */
export interface EvalDay {
  madeAt: number;
  price: Record<string, Partial<Record<Horizon, EvalCell>>>;
  score: Record<string, Partial<Record<Horizon, EvalCell>>>;
}

export interface AdviceCell {
  n: number;
  /** the recommended AZ was within the tolerance of the lowest price */
  hits: number;
  /** the same for the AZ that was lowest when the explanation was made */
  baseHits: number;
}

export interface AccuracyFile {
  builtAt: number;
  price: { own: EvalDay['price']; gpu: Partial<Record<Horizon, EvalCell>>; general: Partial<Record<Horizon, EvalCell>> };
  score: { own: EvalDay['score']; all: Partial<Record<Horizon, EvalCell>> };
  advice: Partial<Record<Horizon, AdviceCell>>;
}

/** The id of a price series: what a request to the model names it and the key of `skipped`. */
export const priceSeriesId = (region: string, type: string, az: string): string => `p|${region}|${type}|${az}`;
/** The id of the score series of a score configuration in a region. */
export const scoreSeriesId = (region: string, configId: string): string => `s|${region}|${configId}`;
/** The key of the price samples of a type in a region (all its AZs together). */
export const pairKey = (region: string, type: string): string => `${region}|${type}`;
/** The key of the score samples of a score configuration in a region. */
export const configKey = (region: string, configId: string): string => `${region}|${configId}`;

const round6 = (v: number): number => Math.round(v * 1e6) / 1e6;

/** The last full hour at or before `now`: where a history ends and its forecast starts. */
export function gridEnd(now: number): number {
  return Math.floor(now / GRID_SEC) * GRID_SEC;
}

/**
 * The value in effect at each full hour, from the first full hour the series has a value to
 * `asOf` (a full hour), the last CONTEXT_STEPS hours at most. Null under MIN_STEPS hours. Points
 * are ascending by time; a point after `asOf` or without a finite value is not used.
 */
export function gridSample(points: readonly SeriesPoint[], asOf: number): number[] | null {
  let i = 0;
  while (i < points.length && !Number.isFinite((points[i] as SeriesPoint)[1])) i += 1;
  if (i === points.length || (points[i] as SeriesPoint)[0] > asOf) return null;
  const first = Math.ceil((points[i] as SeriesPoint)[0] / GRID_SEC) * GRID_SEC;
  const start = Math.max(first, asOf - (CONTEXT_STEPS - 1) * GRID_SEC);
  const out: number[] = [];
  let current = Number.NaN;
  for (let t = start; t <= asOf; t += GRID_SEC) {
    while (i < points.length && (points[i] as SeriesPoint)[0] <= t) {
      const v = (points[i] as SeriesPoint)[1];
      if (Number.isFinite(v)) current = v;
      i += 1;
    }
    out.push(current);
  }
  return out.length < MIN_STEPS ? null : out;
}

/** The finite points at or before `asOf`, ascending as given. */
function usable(points: readonly SeriesPoint[], asOf: number): SeriesPoint[] {
  return points.filter((p) => p[0] <= asOf && Number.isFinite(p[1]));
}

/** The average by time of the value in effect from `from` to `to`; the series must have a value at `from`. */
function timeAverage(points: readonly SeriesPoint[], from: number, to: number): number {
  let sum = 0;
  let at = from;
  let value = valueAt(points, from) as number;
  for (const [t, v] of points) {
    if (t <= from) continue;
    if (t >= to) break;
    sum += value * (t - at);
    at = t;
    value = v;
  }
  sum += value * (to - at);
  return sum / (to - from);
}

/**
 * The two simple forecasts a model forecast is compared with: the value at `asOf` ("it does not
 * change") and the average by time of the 7 days before `asOf`, or of the time the series exists
 * when that is shorter. Null when the series has no value at `asOf`.
 */
export function baselines(points: readonly SeriesPoint[], asOf: number): { last: number; avg7: number } | null {
  const used = usable(points, asOf);
  const firstPoint = used[0];
  if (!firstPoint) return null;
  const last = valueAt(used, asOf) as number;
  const from = Math.max(asOf - WEEK_SEC, firstPoint[0]);
  return { last, avg7: from < asOf ? round6(timeAverage(used, from, asOf)) : last };
}

/** A forecast price is never below 0 and never above the On-Demand price, when that is known. */
export function clipPrice(v: number, od: number | null): number {
  const floor = Math.max(0, v);
  return od == null ? floor : Math.min(floor, od);
}

/** A placement score is from 1 to 10. */
export function clipScore(v: number): number {
  return Math.min(10, Math.max(1, v));
}

/**
 * What is stored of one series: the nine [P10, P50, P90] rows the model gave for PATH_STEPS,
 * cut to the allowed range, in order and rounded to six decimals. Null when the rows cannot be
 * used: a wrong count, a value that is not a number, or a median of 0 or less after the cut.
 */
export function storedSeries(o: { steps: number; base: { last: number; avg7: number }; rows: number[][]; clip(v: number): number }): StoredSeries | null {
  if (o.rows.length !== PATH_STEPS.length) return null;
  const q: number[][] = [];
  for (const row of o.rows) {
    if (row.length !== QUANTILES.length || !row.every((v) => Number.isFinite(v))) return null;
    const mid = o.clip(row[1] as number);
    if (!(mid > 0)) return null;
    const low = Math.min(o.clip(row[0] as number), mid);
    const high = Math.max(o.clip(row[2] as number), mid);
    q.push([round6(low), round6(mid), round6(high)]);
  }
  return { last: o.base.last, avg7: o.base.avg7, days: Math.floor(o.steps / 24), q };
}

/**
 * Up or down when the forecast median leaves the band around the value now: more than
 * PRICE_BAND_PCT percent for a price, a whole point for a score.
 */
export function directionOf(kind: 'price' | 'score', mid: number, last: number): Direction {
  if (kind === 'score') {
    const diff = Math.round(mid) - Math.round(last);
    return diff >= 1 ? 'up' : diff <= -1 ? 'down' : 'flat';
  }
  const pct = changePct(mid, last);
  if (pct == null) return 'flat';
  return pct > PRICE_BAND_PCT ? 'up' : pct < -PRICE_BAND_PCT ? 'down' : 'flat';
}

/** A stored series as the screen gets it. `generatedAt` is the forecast time of the stored values. */
export function toSeriesForecast(s: StoredSeries, generatedAt: number, kind: 'price' | 'score'): SeriesForecast {
  const path: QuantilePoint[] = s.q.map((row, i) => ({ step: PATH_STEPS[i] as number, low: row[0] as number, mid: row[1] as number, high: row[2] as number }));
  const horizons: HorizonForecast[] = [];
  for (const horizon of FORECAST_HORIZONS) {
    const point = path.find((p) => p.step === HORIZON_STEPS[horizon]);
    if (!point) continue;
    horizons.push({
      horizon, targetAt: generatedAt + point.step * GRID_SEC, low: point.low, mid: point.mid, high: point.high,
      direction: directionOf(kind, point.mid, s.last),
    });
  }
  return { last: s.last, avg7: s.avg7, historyDays: s.days, horizons, path };
}

/**
 * The AZ with the lowest 24-hour median price; among equals the lowest price now, then the name.
 * It is chosen by price only: interruption and placement score are known per region, not per AZ.
 */
export function lowestAz(azs: AzForecast[]): string {
  const mid24 = (a: AzForecast): number => a.horizons.find((h) => h.horizon === '24h')?.mid ?? Number.POSITIVE_INFINITY;
  const sorted = [...azs].sort((a, b) => mid24(a) - mid24(b) || a.last - b.last || (a.az < b.az ? -1 : a.az > b.az ? 1 : 0));
  return sorted[0]?.az ?? '';
}

/** The error of a forecast in percent of the actual value, which must be above 0 (0 otherwise). */
export function apePct(pred: number, actual: number): number {
  return actual > 0 ? (Math.abs(pred - actual) / actual) * 100 : 0;
}

export function emptyCell(): EvalCell {
  return { n: 0, ape: 0, apePrev: 0, apeAvg7: 0, hits: 0, bt: 0 };
}

/** Adds one forecast and its actual value to a cell. A sample without a usable actual value or forecast is not added. */
export function addSample(
  cell: EvalCell,
  s: { actual: number; low: number; mid: number; high: number; last: number; avg7: number },
  backtest = false,
): void {
  if (!(s.actual > 0) || ![s.actual, s.low, s.mid, s.high, s.last, s.avg7].every((v) => Number.isFinite(v))) return;
  cell.n += 1;
  cell.ape += apePct(s.mid, s.actual);
  cell.apePrev += apePct(s.last, s.actual);
  cell.apeAvg7 += apePct(s.avg7, s.actual);
  if (s.low <= s.actual && s.actual <= s.high) cell.hits += 1;
  if (backtest) cell.bt += 1;
}

export function mergeCells(a: EvalCell, b: EvalCell): EvalCell {
  return { n: a.n + b.n, ape: a.ape + b.ape, apePrev: a.apePrev + b.apePrev, apeAvg7: a.apeAvg7 + b.apeAvg7, hits: a.hits + b.hits, bt: a.bt + b.bt };
}

/** The averages of a cell. A cell without samples gives zeros with `n` 0: the screen says that nothing was evaluated yet. */
export function accuracyOf(cell: EvalCell, horizon: Horizon, scope: 'own' | 'group'): ForecastAccuracy {
  const per = (sum: number): number => (cell.n > 0 ? round6(sum / cell.n) : 0);
  return { horizon, scope, n: cell.n, backtestN: cell.bt, mape: per(cell.ape), mapePrev: per(cell.apePrev), mapeAvg7: per(cell.apeAvg7), hitRate: per(cell.hits) };
}

export interface PriceStats {
  min90: number;
  max90: number;
  /** by time */
  avg90: number;
  /** null when the history does not reach that far back */
  change7dPct: number | null;
  change30dPct: number | null;
  /** how many times the price changed in the last 30 days */
  changes30d: number;
}

/**
 * What the last 90 days of a price series looked like at `asOf`, for the explanation. The range
 * starts where the series starts when that is later. Null when the series has no value at `asOf`.
 */
export function priceStats(points: readonly SeriesPoint[], asOf: number): PriceStats | null {
  const used = usable(points, asOf);
  const firstPoint = used[0];
  if (!firstPoint) return null;
  const now = valueAt(used, asOf) as number;
  const from = Math.max(asOf - 90 * DAY_SEC, firstPoint[0]);
  let min = valueAt(used, from) as number;
  let max = min;
  let changes30d = 0;
  let prev: number | null = null;
  for (const [t, v] of used) {
    if (t > from) {
      min = Math.min(min, v);
      max = Math.max(max, v);
    }
    if (t > asOf - 30 * DAY_SEC && prev !== null && v !== prev) changes30d += 1;
    prev = v;
  }
  return {
    min90: min,
    max90: max,
    avg90: from < asOf ? round6(timeAverage(used, from, asOf)) : now,
    change7dPct: changePct(now, valueAt(used, asOf - WEEK_SEC)),
    change30dPct: changePct(now, valueAt(used, asOf - 30 * DAY_SEC)),
    changes30d,
  };
}

const PROFILE_CELLS = 7 * 24;

/**
 * The average placement score by weekday and hour in UTC (cell 0 is Monday 00:00 to 01:00) over
 * the full hours from `from` to `to`. `days` is how many full days of that range the series has
 * a value for; under REFERENCE_DAYS there are no cells. A cell without an hour is null.
 */
export function scoreProfile(points: readonly SeriesPoint[], from: number, to: number): { days: number; cells: Array<number | null> | null } {
  const used = usable(points, to);
  const firstPoint = used[0];
  if (!firstPoint) return { days: 0, cells: null };
  const start = Math.ceil(Math.max(from, firstPoint[0]) / GRID_SEC) * GRID_SEC;
  const days = Math.max(0, Math.floor((to - start) / DAY_SEC));
  if (days < REFERENCE_DAYS) return { days, cells: null };
  const sums = new Array<number>(PROFILE_CELLS).fill(0);
  const counts = new Array<number>(PROFILE_CELLS).fill(0);
  let i = 0;
  let current = Number.NaN;
  for (let t = start; t < to; t += GRID_SEC) {
    while (i < used.length && (used[i] as SeriesPoint)[0] <= t) current = (used[i++] as SeriesPoint)[1];
    // 1970-01-01 was a Thursday: day 0 is weekday 3 when Monday is 0
    const cell = ((Math.floor(t / DAY_SEC) + 3) % 7) * 24 + (Math.floor(t / GRID_SEC) % 24);
    sums[cell] = (sums[cell] as number) + current;
    counts[cell] = (counts[cell] as number) + 1;
  }
  return { days, cells: sums.map((sum, c) => ((counts[c] as number) > 0 ? Math.round((sum / (counts[c] as number)) * 100) / 100 : null)) };
}

/** Moves weekday-and-hour cells from UTC to a time zone `offsetHours` ahead of it: the cell at UTC Monday 00:00 lands at Monday `offsetHours`:00. */
export function shiftProfile<T>(cells: readonly T[], offsetHours: number): T[] {
  const n = cells.length;
  return cells.map((_, i) => cells[(((i - offsetHours) % n) + n) % n] as T);
}

/** Whether the price of `az` was within ADVICE_TOLERANCE_PCT percent of the lowest of the AZs. */
export function adviceHit(actualByAz: Record<string, number>, az: string): boolean {
  const own = actualByAz[az];
  const values = Object.values(actualByAz).filter((v) => Number.isFinite(v));
  if (own === undefined || !Number.isFinite(own) || values.length === 0) return false;
  return own <= Math.min(...values) * (1 + ADVICE_TOLERANCE_PCT / 100);
}

/** Whether a forecast made at `generatedAt` is shown as old at `now`. */
export function isStale(generatedAt: number, now: number): boolean {
  return now - generatedAt > STALE_SEC;
}
