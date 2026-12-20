import { valueAt, type SeriesEntry, type SeriesPoint } from '@spot-monitor/shared';

/**
 * The lowest price over the AZs of a type between `from` and `to`, as steps: a point where the
 * lowest price changes, the first at `from` (the value in effect there) or at the first price after it.
 */
export function minSeries(entries: SeriesEntry[], from: number, to: number): SeriesPoint[] {
  const times = new Set<number>([from]);
  for (const entry of entries) {
    for (const [t] of entry.points) {
      if (t > from && t <= to) times.add(t);
    }
  }
  const steps: SeriesPoint[] = [];
  let last: number | null = null;
  for (const t of [...times].sort((a, b) => a - b)) {
    let min: number | null = null;
    for (const entry of entries) {
      const value = valueAt(entry.points, t);
      if (value == null || !Number.isFinite(value)) continue;
      if (min == null || value < min) min = value;
    }
    if (min == null || min === last) continue;
    steps.push([t, min]);
    last = min;
  }
  return steps;
}

/** The lowest and the highest value of a series; null when it has no point. */
export function rangeOf(points: readonly SeriesPoint[]): { low: number; high: number } | null {
  let range: { low: number; high: number } | null = null;
  for (const [, value] of points) {
    if (range == null) range = { low: value, high: value };
    else {
      if (value < range.low) range.low = value;
      if (value > range.high) range.high = value;
    }
  }
  return range;
}
