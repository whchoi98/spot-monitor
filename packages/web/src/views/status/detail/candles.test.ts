import type { SeriesPoint } from '@spot-monitor/shared';
import { describe, expect, it } from 'vitest';
import { dailyCandles, localStartOfDay } from './candles.js';

const DAY = 86400;
/** a midnight in UTC */
const D0 = 20_000 * DAY;
const at = (day: number, hour: number): number => D0 + day * DAY + hour * 3600;
const flat = (t: number, v: number) => ({ t, open: v, high: v, low: v, close: v });
/** the midnights of a calendar that is `hours` ahead of UTC */
const zone = (hours: number) => (sec: number): number => Math.floor((sec + hours * 3600) / DAY) * DAY - hours * 3600;
const utc = zone(0);

describe('dailyCandles', () => {
  it('opens a day with the value in effect at its start and reads the high and the low of the day', () => {
    const points: SeriesPoint[] = [[at(0, 6), 0.1], [at(1, 3), 0.14], [at(1, 9), 0.08], [at(1, 20), 0.12]];
    expect(dailyCandles(points, { from: at(0, 0), to: at(2, 0), startOfDay: utc })).toEqual([
      flat(at(0, 0) * 1000, 0.1),
      { t: at(1, 0) * 1000, open: 0.1, high: 0.14, low: 0.08, close: 0.12 },
    ]);
  });
  it('gives a day without a change four equal values', () => {
    const candles = dailyCandles([[at(0, 6), 0.2]], { from: at(0, 0), to: at(3, 0), startOfDay: utc });
    expect(candles).toEqual([flat(at(0, 0) * 1000, 0.2), flat(at(1, 0) * 1000, 0.2), flat(at(2, 0) * 1000, 0.2)]);
  });
  it('has one candle for one point and none for no point, without a value that is not a number', () => {
    expect(dailyCandles([[at(0, 10), 0.3]], { from: at(0, 0), to: at(0, 20), startOfDay: utc })).toEqual([flat(at(0, 0) * 1000, 0.3)]);
    expect(dailyCandles([], { from: at(0, 0), to: at(3, 0), startOfDay: utc })).toEqual([]);
    expect(dailyCandles([[at(0, 1), Number.NaN], [at(0, 2), 0.3]], { from: at(0, 0), to: at(0, 20), startOfDay: utc })).toEqual([flat(at(0, 0) * 1000, 0.3)]);
  });
  it('makes no day before the first point', () => {
    expect(dailyCandles([[at(2, 5), 0.5]], { from: at(0, 0), to: at(3, 0), startOfDay: utc })).toEqual([flat(at(2, 0) * 1000, 0.5)]);
  });
  it('has no candle for the day a range begins in the middle of: its prices before the range are not known', () => {
    const points: SeriesPoint[] = [[at(-5, 0), 0.4], [at(0, 20), 0.5], [at(1, 12), 0.6]];
    expect(dailyCandles(points, { from: at(0, 8), to: at(2, 0), startOfDay: utc })).toEqual([{ t: at(1, 0) * 1000, open: 0.5, high: 0.6, low: 0.5, close: 0.6 }]);
    // a range that begins at a midnight cuts no day
    expect(dailyCandles(points, { from: at(0, 0), to: at(2, 0), startOfDay: utc })).toEqual([
      { t: at(0, 0) * 1000, open: 0.4, high: 0.5, low: 0.4, close: 0.5 },
      { t: at(1, 0) * 1000, open: 0.5, high: 0.6, low: 0.5, close: 0.6 },
    ]);
  });
  it('keeps the day of the first point when the history begins inside the range', () => {
    expect(dailyCandles([[at(0, 10), 0.3], [at(1, 2), 0.2]], { from: at(0, 8), to: at(2, 0), startOfDay: utc })).toEqual([
      flat(at(0, 0) * 1000, 0.3),
      { t: at(1, 0) * 1000, open: 0.3, high: 0.3, low: 0.2, close: 0.2 },
    ]);
  });
  it('cuts the days at the midnights of the calendar when the clock changes: a day of 23 hours keeps its own date', () => {
    // 8 hours behind UTC until the clock goes forward at 10:00 UTC of day 1, 7 hours behind after it
    const change = at(1, 10);
    const behind = (sec: number, hours: number): number => Math.floor((sec - hours * 3600) / DAY) * DAY + hours * 3600;
    const spring = (sec: number): number => (sec >= change && behind(sec, 7) >= change ? behind(sec, 7) : behind(sec, 8));
    const points: SeriesPoint[] = [[at(0, 9), 1], [at(1, 9), 2], [at(2, 7.5), 3], [at(3, 6), 4]];
    expect(dailyCandles(points, { from: at(0, 8), to: at(4, 7), startOfDay: spring })).toEqual([
      flat(at(0, 8) * 1000, 1),
      { t: at(1, 8) * 1000, open: 1, high: 2, low: 1, close: 2 },
      // the day after the change begins an hour earlier in UTC: 07:30 belongs to it, not to the day before
      { t: at(2, 7) * 1000, open: 2, high: 4, low: 2, close: 4 },
      flat(at(3, 7) * 1000, 4),
    ]);
  });
  it('ends when the calendar does not move on, in place of running without end', () => {
    expect(dailyCandles([[at(0, 1), 1]], { from: at(0, 0), to: at(3, 0), startOfDay: () => at(0, 0) })).toEqual([]);
    expect(dailyCandles([[at(0, 1), 1]], { from: at(0, 0), to: at(3, 0), startOfDay: () => Number.NaN })).toEqual([]);
  });
  it('cuts the days at the midnight of the time zone', () => {
    // 9 hours ahead of UTC: a day begins at 15:00 UTC
    const points: SeriesPoint[] = [[at(0, 14), 1], [at(0, 16), 2]];
    expect(dailyCandles(points, { from: at(0, 0), to: at(1, 0), startOfDay: zone(9) })).toEqual([
      flat(at(-1, 15) * 1000, 1),
      { t: at(0, 15) * 1000, open: 1, high: 2, low: 1, close: 2 },
    ]);
  });
  it('closes the last candle with the value at the end of the range', () => {
    const points: SeriesPoint[] = [[at(0, 1), 1], [at(0, 10), 3], [at(0, 18), 2]];
    expect(dailyCandles(points, { from: at(0, 0), to: at(0, 12), startOfDay: utc })).toEqual([{ t: at(0, 0) * 1000, open: 1, high: 3, low: 1, close: 3 }]);
    expect(dailyCandles([[at(0, 1), 1], [at(0, 12), 5]], { from: at(0, 0), to: at(0, 12), startOfDay: utc })).toEqual([{ t: at(0, 0) * 1000, open: 1, high: 5, low: 1, close: 5 }]);
  });
  it('gives a change at a midnight to the day that begins there', () => {
    expect(dailyCandles([[at(0, 1), 1], [at(1, 0), 2]], { from: at(0, 0), to: at(2, 0), startOfDay: utc })).toEqual([flat(at(0, 0) * 1000, 1), flat(at(1, 0) * 1000, 2)]);
  });
  it('reads the points in the order of their times', () => {
    const points: SeriesPoint[] = [[at(0, 20), 3], [at(0, 2), 1], [at(0, 10), 2]];
    expect(dailyCandles(points, { from: at(0, 0), to: at(1, 0), startOfDay: utc })).toEqual([{ t: at(0, 0) * 1000, open: 1, high: 3, low: 1, close: 3 }]);
  });
  it('has no candle for a range without a length', () => {
    expect(dailyCandles([[at(0, 1), 1]], { from: at(1, 0), to: at(1, 0), startOfDay: utc })).toEqual([]);
    expect(dailyCandles([[at(0, 1), 1]], { from: at(2, 0), to: at(1, 0), startOfDay: utc })).toEqual([]);
  });
});

describe('localStartOfDay', () => {
  it('is the midnight of this calendar before a time, on the same date', () => {
    for (const sec of [at(0, 0), at(0, 13), at(40, 23.99), at(200, 6.5)]) {
      const start = localStartOfDay(sec);
      const midnight = new Date(start * 1000);
      expect([midnight.getMinutes(), midnight.getSeconds(), midnight.getMilliseconds()]).toEqual([0, 0, 0]);
      expect(midnight.toDateString()).toBe(new Date(sec * 1000).toDateString());
      expect(start).toBeLessThanOrEqual(sec);
      expect(sec - start).toBeLessThan(25 * 3600);
    }
  });
});
