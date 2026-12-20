import { describe, expect, it } from 'vitest';
import { changePct, DAY_SEC, TREND_POINTS, TREND_STEP_SEC, trendTimes, valueAt, WEEK_SEC } from './change.js';
import type { SeriesPoint } from './types.js';

const points: SeriesPoint[] = [[10, 1], [20, 2]];

describe('valueAt', () => {
  it('returns the value in effect at a time: the last point at or before it', () => {
    expect(valueAt(points, 10)).toBe(1);
    expect(valueAt(points, 19)).toBe(1);
    expect(valueAt(points, 20)).toBe(2);
    expect(valueAt(points, 25)).toBe(2);
  });
  it('returns null before the first point and for an empty list', () => {
    expect(valueAt(points, 9)).toBeNull();
    expect(valueAt([], 5)).toBeNull();
  });
});

describe('changePct', () => {
  it('gives the change from the earlier value in percent with two decimals', () => {
    expect(changePct(1.05, 1)).toBe(5);
    expect(changePct(0.0312, 0.0308)).toBe(1.3);
    expect(changePct(0.5, 1)).toBe(-50);
  });
  it('gives a plain zero, not minus zero, for a change that rounds to nothing', () => {
    expect(Object.is(changePct(0.99999999, 1), 0)).toBe(true);
    expect(Object.is(changePct(1, 1), 0)).toBe(true);
  });
  it('returns null when a value is missing or the earlier one is not a positive number', () => {
    const cases: Array<[number | null | undefined, number | null | undefined]> = [
      [1, null], [null, 1], [1, undefined], [undefined, 1], [1, 0], [1, -2], [Number.NaN, 1], [1, Number.NaN], [1, Infinity], [Infinity, 1],
    ];
    for (const [now, prev] of cases) expect(changePct(now, prev)).toBeNull();
  });
});

describe('trendTimes', () => {
  it('gives 29 times six hours apart that end at the given time', () => {
    const times = trendTimes(1_000_000);
    expect(times).toHaveLength(TREND_POINTS);
    expect(times.at(-1)).toBe(1_000_000);
    expect(times[0]).toBe(1_000_000 - 28 * 21600);
    expect((times[1] as number) - (times[0] as number)).toBe(TREND_STEP_SEC);
  });
  it('covers exactly seven days', () => {
    expect((TREND_POINTS - 1) * TREND_STEP_SEC).toBe(WEEK_SEC);
    expect(WEEK_SEC).toBe(7 * DAY_SEC);
  });
});
