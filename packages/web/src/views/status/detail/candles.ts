import type { SeriesPoint } from '@spot-monitor/shared';

/** A time in the next day, whatever the length of this one: a clock change makes a day 23 or 25 hours long. */
const INTO_NEXT_DAY_SEC = 36 * 3600;

/** One day of a price: `t` is the start of the day in milliseconds. */
export interface Candle {
  t: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

export interface CandleRange {
  /** epoch seconds */
  from: number;
  to: number;
  /** the start of the day a time lies in, in epoch seconds: the midnight of the reader's calendar */
  startOfDay: (sec: number) => number;
}

/** The midnight of this browser's calendar before a time, in epoch seconds. */
export function localStartOfDay(sec: number): number {
  const day = new Date(sec * 1000);
  day.setHours(0, 0, 0, 0);
  return Math.floor(day.getTime() / 1000);
}

/**
 * The days of a stored series as candles. The series holds a point per change and a value stays
 * in effect until the next one, so a day opens with the value in effect at its start (its first
 * value when there was none), closes with the one in effect at its end, or at the end of the range,
 * and a day without a change has four equal values. A change at a midnight belongs to the day that
 * begins there. No day is made before the first point, and none for a day the range begins in the
 * middle of: the prices of its first part are not in the series, so its high and low are not known.
 */
export function dailyCandles(points: readonly SeriesPoint[], range: CandleRange): Candle[] {
  const { from, to, startOfDay } = range;
  const sorted = points.filter((point) => Number.isFinite(point[0]) && Number.isFinite(point[1])).sort((a, b) => a[0] - b[0]);
  const first = sorted[0];
  if (!first || !(to > from)) return [];
  const dayAfter = (start: number): number => startOfDay(start + INTO_NEXT_DAY_SEC);
  let start = startOfDay(Math.max(from, first[0]));
  if (first[0] < from && start < from) start = dayAfter(start);

  const candles: Candle[] = [];
  let next = 0;
  let value: number | null = null;
  while (start < to) {
    const end = dayAfter(start);
    // a calendar that does not move on would never reach the end of the range
    if (!(end > start)) break;
    const lo = Math.max(start, from);
    const hi = Math.min(end, to);
    while (next < sorted.length && sorted[next]![0] <= lo) value = sorted[next++]![1];
    let open = value;
    let high = value;
    let low = value;
    // the end of the range is read, the end of a day is the start of the next
    while (next < sorted.length && (sorted[next]![0] < hi || (hi === to && sorted[next]![0] === hi))) {
      value = sorted[next++]![1];
      open ??= value;
      high = high === null ? value : Math.max(high, value);
      low = low === null ? value : Math.min(low, value);
    }
    if (open !== null && high !== null && low !== null && value !== null) candles.push({ t: start * 1000, open, high, low, close: value });
    start = end;
  }
  return candles;
}
