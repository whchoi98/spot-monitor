import type { SeriesPoint } from '@spot-monitor/shared';

/** One point of one AZ, as the charts read it. `t` is in milliseconds. */
export interface ChartRow {
  t: number;
  az: string;
  v: number;
}

export interface AzSeries {
  az: string;
  points: SeriesPoint[];
}

const byName = new Intl.Collator('en', { numeric: true });

/** Every point as a chart row, by AZ name and then by time. A value that is not a number is left out. */
export function toChartRows(series: AzSeries[]): ChartRow[] {
  const rows: ChartRow[] = [];
  for (const { az, points } of [...series].sort((a, b) => byName.compare(a.az, b.az))) {
    const sorted = [...points].sort((a, b) => a[0] - b[0]);
    for (const [at, value] of sorted) {
      if (Number.isFinite(value)) rows.push({ t: at * 1000, az, v: value });
    }
  }
  return rows;
}

/** Seconds between two readings of a history of this many days: the shortest round step that keeps a chart within 360 positions. */
export function gridStepSec(days: number): number {
  const steps = [1800, 3600, 7200, 10800, 21600, 43200, 86400];
  return steps.find((step) => (days * 86400) / step <= 360) ?? 86400;
}

export interface SampleRange {
  /** epoch seconds */
  from: number;
  to: number;
  stepSec: number;
}

/**
 * Reads every series at the same times: both ends of the window and every multiple of the step between.
 * A stored series holds a point per change, and a value stays in effect until the next one, so the
 * reading at a time is the last point at or before it. A series has no reading before its first point.
 */
export function sampleSeries(series: AzSeries[], range: SampleRange): AzSeries[] {
  const { from, to, stepSec } = range;
  const grid: number[] = [];
  if (to > from && stepSec > 0) {
    grid.push(from);
    for (let at = (Math.floor(from / stepSec) + 1) * stepSec; at < to; at += stepSec) grid.push(at);
    grid.push(to);
  }
  return series.map(({ az, points }) => {
    const sorted = [...points].sort((a, b) => a[0] - b[0]);
    const read: SeriesPoint[] = [];
    let next = 0;
    let value: number | null = null;
    for (const at of grid) {
      while (next < sorted.length && sorted[next]![0] <= at) {
        value = sorted[next]![1];
        next += 1;
      }
      if (value != null) read.push([at, value]);
    }
    return { az, points: read };
  });
}

export interface RangeStat {
  az: string;
  first: number | null;
  last: number | null;
  /** change from the first to the last value in percent, one decimal; null without a first value to compare with */
  changePct: number | null;
  low: number | null;
  high: number | null;
}

/** What each AZ did between two times (milliseconds, both included), in the order of the rows. */
export function rangeStats(rows: ChartRow[], fromMs: number, toMs: number): RangeStat[] {
  const stats = new Map<string, RangeStat>();
  for (const row of rows) {
    let stat = stats.get(row.az);
    if (!stat) {
      stat = { az: row.az, first: null, last: null, changePct: null, low: null, high: null };
      stats.set(row.az, stat);
    }
    if (row.t < fromMs || row.t > toMs) continue;
    if (stat.first == null) stat.first = row.v;
    stat.last = row.v;
    stat.low = stat.low == null ? row.v : Math.min(stat.low, row.v);
    stat.high = stat.high == null ? row.v : Math.max(stat.high, row.v);
  }
  for (const stat of stats.values()) {
    if (stat.first != null && stat.last != null && stat.first !== 0) {
      stat.changePct = Math.round(((stat.last - stat.first) / stat.first) * 1000) / 10 + 0;
    }
  }
  return [...stats.values()];
}
