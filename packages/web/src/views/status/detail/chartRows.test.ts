import { describe, expect, it } from 'vitest';
import { gridStepSec, rangeStats, sampleSeries, toChartRows } from './chartRows.js';

describe('toChartRows', () => {
  it('turns every point into a row in milliseconds, ordered by AZ and then by time', () => {
    const rows = toChartRows([
      { az: 'b', points: [[100, 0.4], [200, 0.5], [300, 0.6]] },
      { az: 'a', points: [[100, 0.1], [200, 0.2]] },
    ]);
    expect(rows).toEqual([
      { t: 100_000, az: 'a', v: 0.1 },
      { t: 200_000, az: 'a', v: 0.2 },
      { t: 100_000, az: 'b', v: 0.4 },
      { t: 200_000, az: 'b', v: 0.5 },
      { t: 300_000, az: 'b', v: 0.6 },
    ]);
  });

  it('leaves out an AZ without points', () => {
    expect(toChartRows([{ az: 'a', points: [] }, { az: 'b', points: [[100, 1]] }])).toEqual([{ t: 100_000, az: 'b', v: 1 }]);
    expect(toChartRows([])).toEqual([]);
  });

  it('leaves out a value that is not a number', () => {
    const rows = toChartRows([{ az: 'a', points: [[100, Number.NaN], [200, 2], [300, Number.POSITIVE_INFINITY]] }]);
    expect(rows).toEqual([{ t: 200_000, az: 'a', v: 2 }]);
  });
});

describe('sampleSeries', () => {
  const range = { from: 100, to: 400, stepSec: 100 };

  it('reads the value in effect at each grid time, starting from a point before the window', () => {
    const [a] = sampleSeries([{ az: 'a', points: [[90, 1], [250, 2]] }], range);
    expect(a).toEqual({ az: 'a', points: [[100, 1], [200, 1], [300, 2], [400, 2]] });
  });

  it('starts a series that begins inside the window at the first grid time after its first point', () => {
    const [a] = sampleSeries([{ az: 'a', points: [[250, 2]] }], range);
    expect(a?.points).toEqual([[300, 2], [400, 2]]);
  });

  it('puts the grid on multiples of the step and keeps both ends of the window', () => {
    const [a] = sampleSeries([{ az: 'a', points: [[0, 5]] }], { from: 130, to: 350, stepSec: 100 });
    expect(a?.points.map((p) => p[0])).toEqual([130, 200, 300, 350]);
  });

  it('gives every AZ the same times, so one position on the chart reads all of them', () => {
    const [a, b] = sampleSeries([{ az: 'a', points: [[90, 1], [150, 3]] }, { az: 'b', points: [[95, 7], [390, 8]] }], range);
    expect(a?.points).toEqual([[100, 1], [200, 3], [300, 3], [400, 3]]);
    expect(b?.points).toEqual([[100, 7], [200, 7], [300, 7], [400, 8]]);
  });

  it('keeps an AZ without points empty and ignores points after the window', () => {
    const [a, b] = sampleSeries([{ az: 'a', points: [] }, { az: 'b', points: [[90, 1], [500, 9]] }], range);
    expect(a).toEqual({ az: 'a', points: [] });
    expect(b?.points).toEqual([[100, 1], [200, 1], [300, 1], [400, 1]]);
  });

  it('returns nothing to draw for a window that is empty or turned around', () => {
    expect(sampleSeries([{ az: 'a', points: [[90, 1]] }], { from: 400, to: 400, stepSec: 100 })[0]?.points).toEqual([]);
    expect(sampleSeries([{ az: 'a', points: [[90, 1]] }], { from: 500, to: 400, stepSec: 100 })[0]?.points).toEqual([]);
  });
});

describe('gridStepSec', () => {
  it('reads 7 days every 30 minutes, 14 days every hour, 30 days every 2 hours and 90 days every 6 hours', () => {
    expect([7, 14, 30, 90].map(gridStepSec)).toEqual([1800, 3600, 7200, 21600]);
  });

  it('never asks a chart for more than 360 positions', () => {
    for (let days = 1; days <= 90; days++) expect((days * 86400) / gridStepSec(days)).toBeLessThanOrEqual(360);
  });
});

describe('rangeStats', () => {
  const rows = toChartRows([
    { az: 'a', points: [[100, 10], [200, 12], [300, 9], [400, 11]] },
    { az: 'b', points: [[300, 4], [400, 5]] },
    { az: 'c', points: [[100, 0], [200, 0]] },
  ]);

  it('gives the first and last value, the change and the extremes of each AZ inside the range', () => {
    expect(rangeStats(rows, 100_000, 300_000)).toEqual([
      { az: 'a', first: 10, last: 9, changePct: -10, low: 9, high: 12 },
      { az: 'b', first: 4, last: 4, changePct: 0, low: 4, high: 4 },
      { az: 'c', first: 0, last: 0, changePct: null, low: 0, high: 0 },
    ]);
  });

  it('keeps an AZ without a value in the range, with nothing to show', () => {
    expect(rangeStats(rows, 100_000, 200_000)[1]).toEqual({ az: 'b', first: null, last: null, changePct: null, low: null, high: null });
  });

  it('rounds the change to one decimal', () => {
    expect(rangeStats(rows, 200_000, 400_000)[0]?.changePct).toBe(-8.3);
  });
});
