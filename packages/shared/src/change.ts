import type { SeriesPoint } from './types.js';

export const DAY_SEC = 86400;
export const WEEK_SEC = 7 * DAY_SEC;
/** The 7-day trend of a type: one value every six hours, the last at the time prices were collected. */
export const TREND_STEP_SEC = 6 * 3600;
export const TREND_POINTS = WEEK_SEC / TREND_STEP_SEC + 1;

/** The value in effect at `t`: that of the last point at or before it. Points are ascending by time. */
export function valueAt(points: readonly SeriesPoint[], t: number): number | null {
  let lo = 0;
  let hi = points.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((points[mid] as SeriesPoint)[0] <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo === 0 ? null : (points[lo - 1] as SeriesPoint)[1];
}

/**
 * Change from an earlier value in percent, two decimals. Null when either value is missing or
 * the earlier one is not a positive number: a missing change is never shown as 0%.
 */
export function changePct(now: number | null | undefined, prev: number | null | undefined): number | null {
  if (now == null || prev == null || !Number.isFinite(now) || !Number.isFinite(prev) || prev <= 0) return null;
  // adding 0 turns -0 into 0, so a change that rounds to nothing has no sign
  return Math.round((now / prev - 1) * 10000) / 100 + 0;
}

/** The times of the trend values, ascending; the last one is `end`. */
export function trendTimes(end: number): number[] {
  return Array.from({ length: TREND_POINTS }, (_, i) => end - (TREND_POINTS - 1 - i) * TREND_STEP_SEC);
}
