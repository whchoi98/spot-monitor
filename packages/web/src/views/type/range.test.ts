import { describe, expect, it } from 'vitest';
import type { SeriesEntry } from '@spot-monitor/shared';
import { minSeries, rangeOf } from './range.js';

const entry = (az: string, points: SeriesEntry['points']): SeriesEntry => ({ az, azId: `${az}-id`, points });

describe('minSeries', () => {
  it('is the lowest price over the AZs as steps, with a point only where the value changes', () => {
    const entries = [entry('a', [[0, 3], [10, 1]]), entry('b', [[0, 2], [20, 5]])];
    expect(minSeries(entries, 0, 30)).toEqual([[0, 2], [10, 1]]);
  });

  it('starts with the value in effect at the start of the window, from a point before it', () => {
    const entries = [entry('a', [[-50, 4], [15, 6]])];
    expect(minSeries(entries, 10, 30)).toEqual([[10, 4], [15, 6]]);
  });

  it('starts at the first price when no AZ has one at the start of the window', () => {
    const entries = [entry('a', [[12, 4]]), entry('b', [])];
    expect(minSeries(entries, 10, 30)).toEqual([[12, 4]]);
  });

  it('leaves out what happened after the window', () => {
    const entries = [entry('a', [[0, 3], [40, 1]])];
    expect(minSeries(entries, 0, 30)).toEqual([[0, 3]]);
  });

  it('skips a value that is not a number', () => {
    const entries = [entry('a', [[0, Number.NaN], [5, 2]]), entry('b', [[0, 3]])];
    expect(minSeries(entries, 0, 30)).toEqual([[0, 3], [5, 2]]);
  });

  it('is empty without a price', () => {
    expect(minSeries([], 0, 30)).toEqual([]);
    expect(minSeries([entry('a', [])], 0, 30)).toEqual([]);
  });
});

describe('rangeOf', () => {
  it('is the lowest and the highest value', () => {
    expect(rangeOf([[0, 2], [10, 1]])).toEqual({ low: 1, high: 2 });
    expect(rangeOf([[0, 2]])).toEqual({ low: 2, high: 2 });
  });

  it('is null for an empty list', () => {
    expect(rangeOf([])).toBeNull();
  });
});
