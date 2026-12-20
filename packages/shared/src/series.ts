import type { SeriesPoint } from './types.js';

/** UTC date of an epoch-second time, 'YYYY-MM-DD'. */
export function dayKey(epochSec: number): string {
  return new Date(epochSec * 1000).toISOString().slice(0, 10);
}

/**
 * Thins a series (ascending by time) to at most maxPoints by keeping the last value of each
 * equal-width time bucket. The last point is always kept, so the current value stays exact.
 */
export function reduceSeries(points: SeriesPoint[], maxPoints: number): SeriesPoint[] {
  if (points.length <= maxPoints || maxPoints < 1) return points;
  const first = points[0]![0];
  const last = points[points.length - 1]![0];
  const width = (last - first) / maxPoints || 1;
  const out: SeriesPoint[] = [];
  let bucket = -1;
  for (const p of points) {
    const b = Math.min(maxPoints - 1, Math.floor((p[0] - first) / width));
    if (b === bucket) out[out.length - 1] = p;
    else {
      out.push(p);
      bucket = b;
    }
  }
  return out;
}
