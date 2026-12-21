import { PATH_STEPS } from '@spot-monitor/shared';
import type { HorizonForecast, SeriesForecast, SeriesPoint } from '@spot-monitor/shared';
import { describe, expect, it } from 'vitest';
import { chartRows, profileRows, scoreRange } from './rows.js';

const G = 1_797_681_600;
const HOUR = 3600;
const DAY = 86_400;
const forecast = (last: number): SeriesForecast => ({
  last, avg7: last, historyDays: 30, horizons: [],
  path: PATH_STEPS.map((step) => ({ step, low: last * 0.9, mid: last + step / 1000, high: last * 1.2 })),
});
const numbers = (rows: ReturnType<typeof chartRows>): number[] => rows.flatMap((r) => [r.t, r.value, r.low, r.high]).filter((v): v is number => v !== null);

describe('chartRows', () => {
  const history: SeriesPoint[] = [[G - 20 * DAY, 0.4], [G - 2 * DAY, 0.5]];
  const rows = chartRows({ history, forecast: forecast(0.5), generatedAt: G });

  it('reads 14 days of the past every 6 hours, without a range', () => {
    const past = rows.filter((r) => r.t < G * 1000);
    expect(past).toHaveLength(56);
    expect(past[0]).toEqual({ t: (G - 14 * DAY) * 1000, value: 0.4, low: null, high: null });
    expect(past[55]).toEqual({ t: (G - 6 * HOUR) * 1000, value: 0.5, low: null, high: null });
    expect(past.every((r, i) => i === 0 || r.t - (past[i - 1]?.t ?? 0) === 6 * HOUR * 1000)).toBe(true);
    // with the row of the forecast time: 57 positions from 14 days ago to now, both ends counted
    expect(rows.filter((r) => r.t <= G * 1000)).toHaveLength(57);
  });
  it('starts the range at the forecast time, where all three values are the value now', () => {
    expect(rows[56]).toEqual({ t: G * 1000, value: 0.5, low: 0.5, high: 0.5 });
  });
  it('follows with the nine positions of the path: the median as the value and P10 to P90 as the range', () => {
    const ahead = rows.slice(57);
    expect(ahead.map((r) => r.t)).toEqual(PATH_STEPS.map((step) => (G + step * HOUR) * 1000));
    expect(ahead[2]).toEqual({ t: (G + 24 * HOUR) * 1000, value: 0.5 + 24 / 1000, low: 0.45, high: 0.6 });
    expect(rows).toHaveLength(66);
  });
  it('starts where the history starts when that is later', () => {
    const short = chartRows({ history: [[G - 3 * DAY, 0.5]], forecast: forecast(0.5), generatedAt: G });
    expect(short.filter((r) => r.t <= G * 1000)).toHaveLength(13);
    expect(short[0]?.t).toBe((G - 3 * DAY) * 1000);
  });
  it('reads as many days as asked for, and points in any order', () => {
    const week = chartRows({ history: [[G - 2 * DAY, 0.5], [G - 20 * DAY, 0.4]], forecast: forecast(0.5), generatedAt: G, days: 7 });
    expect(week.filter((r) => r.t <= G * 1000)).toHaveLength(29);
    expect([week[0]?.value, week[27]?.value]).toEqual([0.4, 0.5]);
  });
  it('has the forecast rows alone without a history', () => {
    const bare = chartRows({ history: [], forecast: forecast(0.5), generatedAt: G });
    expect(bare).toHaveLength(10);
    expect(bare[0]).toEqual({ t: G * 1000, value: 0.5, low: 0.5, high: 0.5 });
  });
  it('never holds a value that is not a number', () => {
    const odd = chartRows({
      history: [[G - 5 * DAY, Number.NaN], [G - 4 * DAY, 0.5], [G - 3 * DAY, Number.POSITIVE_INFINITY], [G - 2 * DAY, 0.6]],
      forecast: { ...forecast(0.6), path: [{ step: 6, low: Number.NaN, mid: 0.6, high: 0.7 }, { step: 12, low: 0.5, mid: 0.6, high: 0.7 }] },
      generatedAt: G,
    });
    expect(numbers(odd).every(Number.isFinite)).toBe(true);
    expect(numbers(rows).every(Number.isFinite)).toBe(true);
    // the reading that is not a number is left out: the value before it stays in effect
    expect(odd.find((r) => r.t === (G - 3 * DAY) * 1000)?.value).toBe(0.5);
    expect(odd.filter((r) => r.t > G * 1000).map((r) => r.t)).toEqual([(G + 12 * HOUR) * 1000]);
    expect(chartRows({ history: [[G - DAY, 0.5]], forecast: forecast(Number.NaN), generatedAt: G }).every((r) => r.low === null)).toBe(true);
  });
});

describe('scoreRange', () => {
  it('rounds the median and both ends of the range to whole scores', () => {
    const f: HorizonForecast = { horizon: '24h', targetAt: G + DAY, low: 6.4, mid: 7.5, high: 8.6, direction: 'flat' };
    expect(scoreRange(f)).toEqual({ low: 6, mid: 8, high: 9 });
  });
});

describe('profileRows', () => {
  const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const cells = (set: Record<number, number>): Array<number | null> => Array.from({ length: 168 }, (_, i) => set[i] ?? null);

  it('leaves out the cells without a value', () => {
    expect(profileRows(cells({ 0: 9, 25: 7 }), 0, days)).toEqual([{ x: '00', y: 'Mon', value: 9 }, { x: '01', y: 'Tue', value: 7 }]);
    expect(profileRows(cells({}), 0, days)).toEqual([]);
  });
  it('moves the cells to the time zone: UTC Monday 00:00 is Monday 09:00 nine hours ahead, and Sunday 20:00 is Monday 05:00', () => {
    expect(profileRows(cells({ 0: 9 }), 9, days)).toEqual([{ x: '09', y: 'Mon', value: 9 }]);
    expect(profileRows(cells({ 164: 4 }), 9, days)).toEqual([{ x: '05', y: 'Mon', value: 4 }]);
  });
  it('gives every cell of a full week, Monday 00:00 first', () => {
    const full = profileRows(Array.from({ length: 168 }, (_, i) => i), 0, days);
    expect(full).toHaveLength(168);
    expect([full[0], full[167]]).toEqual([{ x: '00', y: 'Mon', value: 0 }, { x: '23', y: 'Sun', value: 167 }]);
  });
});
