import { shiftProfile, valueAt } from '@spot-monitor/shared';
import type { HorizonForecast, SeriesForecast, SeriesPoint } from '@spot-monitor/shared';

/** One position of the forecast chart. `t` is in milliseconds. A position of the past has no range. */
export interface ForecastRow {
  t: number;
  value: number | null;
  low: number | null;
  high: number | null;
}

const HOUR_SEC = 3600;
const DAY_SEC = 86_400;
/** The past is read at the step the trend lines read at. */
const PAST_STEP_SEC = 6 * HOUR_SEC;
export const CHART_DAYS = 14;

/**
 * The rows of one forecast chart: the past `days` every 6 hours, then the forecast time, where
 * the range starts as the value now, then the positions of the path with the median as the value
 * and P10 to P90 as the range. The past starts where the history starts when that is later. A
 * reading that is not a number is left out.
 */
export function chartRows(o: { history: readonly SeriesPoint[]; forecast: SeriesForecast; generatedAt: number; days?: number }): ForecastRow[] {
  const points = o.history.filter((p) => Number.isFinite(p[0]) && Number.isFinite(p[1])).sort((a, b) => a[0] - b[0]);
  const rows: ForecastRow[] = [];
  for (let t = o.generatedAt - (o.days ?? CHART_DAYS) * DAY_SEC; t < o.generatedAt; t += PAST_STEP_SEC) {
    const value = valueAt(points, t);
    if (value != null) rows.push({ t: t * 1000, value, low: null, high: null });
  }
  const { last } = o.forecast;
  if (!Number.isFinite(last)) return rows;
  rows.push({ t: o.generatedAt * 1000, value: last, low: last, high: last });
  for (const p of o.forecast.path) {
    if (![p.step, p.low, p.mid, p.high].every(Number.isFinite)) continue;
    rows.push({ t: (o.generatedAt + p.step * HOUR_SEC) * 1000, value: p.mid, low: p.low, high: p.high });
  }
  return rows;
}

/** A placement score is a whole number from 1 to 10: the median and the ends of its range as such. */
export function scoreRange(f: HorizonForecast): { mid: number; low: number; high: number } {
  return { mid: Math.round(f.mid), low: Math.round(f.low), high: Math.round(f.high) };
}

/**
 * The cells of the weekly score profile for a heatmap: one row per cell that has a value, `x` the
 * hour and `y` the weekday, in a time zone `offsetHours` ahead of UTC. `dayNames` starts on Monday.
 */
export function profileRows(cells: ReadonlyArray<number | null>, offsetHours: number, dayNames: readonly string[]): Array<{ x: string; y: string; value: number }> {
  const rows: Array<{ x: string; y: string; value: number }> = [];
  shiftProfile(cells, offsetHours).forEach((value, i) => {
    if (value == null || !Number.isFinite(value)) return;
    rows.push({ x: String(i % 24).padStart(2, '0'), y: dayNames[Math.floor(i / 24)] ?? '', value });
  });
  return rows;
}
