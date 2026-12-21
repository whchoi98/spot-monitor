import { describe, expect, it } from 'vitest';
import {
  ACCURACY_MIN_SAMPLES, ADVICE_TOLERANCE_PCT, CONTEXT_STEPS, FORECAST_HORIZONS, GRID_SEC, HORIZON_STEPS, MIN_STEPS, PATH_STEPS, PREDICTION_STEPS,
  PRICE_BAND_PCT, QUANTILES, REFERENCE_DAYS, STALE_SEC, accuracyOf, addSample, adviceHit, apePct, baselines, clipPrice, clipScore, directionOf,
  emptyCell, gridEnd, gridSample, isStale, lowestAz, mergeCells, priceStats, scoreProfile, shiftProfile, storedSeries, toSeriesForecast,
} from './forecast.js';
import type { AzForecast, StoredSeries } from './forecast.js';
import type { SeriesPoint } from './types.js';

const G = 1_800_000_000;
const HOUR = 3600;
const DAY = 86400;

describe('forecast constants', () => {
  it('holds the grid, the request and the screen numbers of the plan', () => {
    expect(GRID_SEC).toBe(3600);
    expect(CONTEXT_STEPS).toBe(2160);
    expect(MIN_STEPS).toBe(5);
    expect(PREDICTION_STEPS).toBe(168);
    expect(QUANTILES).toEqual([0.1, 0.5, 0.9]);
    expect(PATH_STEPS).toEqual([6, 12, 24, 48, 72, 96, 120, 144, 168]);
    expect(FORECAST_HORIZONS).toEqual(['24h', '7d']);
    expect(HORIZON_STEPS).toEqual({ '24h': 24, '7d': 168 });
    expect(REFERENCE_DAYS).toBe(14);
    expect(STALE_SEC).toBe(10800);
    expect(PRICE_BAND_PCT).toBe(2);
    expect(ACCURACY_MIN_SAMPLES).toBe(20);
    expect(ADVICE_TOLERANCE_PCT).toBe(0.5);
  });
  it('has the two horizons among the stored steps', () => {
    expect(PATH_STEPS[2]).toBe(HORIZON_STEPS['24h']);
    expect(PATH_STEPS[8]).toBe(HORIZON_STEPS['7d']);
    expect(PATH_STEPS.at(-1)).toBe(PREDICTION_STEPS);
  });
});

describe('gridEnd, gridSample', () => {
  it('ends the grid at the last full hour', () => {
    expect(gridEnd(1_800_003_599)).toBe(1_800_000_000);
    expect(gridEnd(G)).toBe(G);
  });
  it('takes the value in effect at each full hour', () => {
    const grid = gridSample([[G - 200 * HOUR, 0.10], [G - 2 * HOUR - 1, 0.12]], G) as number[];
    expect(grid).toHaveLength(201);
    expect(grid.slice(0, 198).every((v) => v === 0.10)).toBe(true);
    expect(grid.slice(198)).toEqual([0.12, 0.12, 0.12]);
  });
  it('does not show a change before the hour it took effect in', () => {
    const grid = gridSample([[G - 200 * HOUR, 0.10], [G - 2 * HOUR + 1, 0.12]], G) as number[];
    expect(grid.slice(-3)).toEqual([0.10, 0.12, 0.12]);
  });
  it('keeps the last 2,160 hours of a longer series', () => {
    expect(gridSample([[G - 3000 * HOUR, 0.3]], G)).toHaveLength(2160);
  });
  it('gives nothing under five steps', () => {
    expect(gridSample([[G - 3 * HOUR, 0.3]], G)).toBeNull();
    expect(gridSample([[G - 4 * HOUR, 0.3]], G)).toHaveLength(5);
  });
  it('starts at the first full hour that has a value', () => {
    expect(gridSample([[G - 4 * HOUR + 1, 0.3]], G)).toBeNull();
    expect(gridSample([[G - 5 * HOUR + 1, 0.3]], G)).toHaveLength(5);
  });
  it('gives nothing for no points and for points after the end, and leaves later points out', () => {
    expect(gridSample([], G)).toBeNull();
    expect(gridSample([[G + 1, 0.3]], G)).toBeNull();
    const grid = gridSample([[G - 10 * HOUR, 0.3], [G + 1, 0.9]], G) as number[];
    expect(grid).toHaveLength(11);
    expect(grid.every((v) => v === 0.3)).toBe(true);
  });
  it('never holds a value that is not a number', () => {
    const grid = gridSample([[G - 10 * HOUR, 0.3], [G - 5 * HOUR, Number.NaN], [G - 2 * HOUR, 0.4]], G) as number[];
    expect(grid).toHaveLength(11);
    expect(grid.every((v) => Number.isFinite(v))).toBe(true);
    expect(grid.slice(-3)).toEqual([0.4, 0.4, 0.4]);
    expect(gridSample([[G - 10 * HOUR, Number.NaN]], G)).toBeNull();
  });
});

describe('baselines, clipPrice, clipScore', () => {
  it('gives the value now and the average of the last seven days by time', () => {
    expect(baselines([[G - 14 * DAY, 0.10], [G - 302_400, 0.20]], G)).toEqual({ last: 0.20, avg7: 0.15 });
  });
  it('averages only over the time the series exists', () => {
    expect(baselines([[G - 172_800, 0.3]], G)).toEqual({ last: 0.3, avg7: 0.3 });
    expect(baselines([[G, 0.3]], G)).toEqual({ last: 0.3, avg7: 0.3 });
  });
  it('gives nothing without a value at the time', () => {
    expect(baselines([], G)).toBeNull();
    expect(baselines([[G + 1, 0.3]], G)).toBeNull();
  });
  it('cuts a price to the range from 0 to the On-Demand price', () => {
    expect(clipPrice(-0.01, 0.5)).toBe(0);
    expect(clipPrice(0.7, 0.5)).toBe(0.5);
    expect(clipPrice(0.7, null)).toBe(0.7);
    expect(clipPrice(0.3, 0.5)).toBe(0.3);
  });
  it('cuts a score to the range from 1 to 10', () => {
    expect(clipScore(0.2)).toBe(1);
    expect(clipScore(11.4)).toBe(10);
    expect(clipScore(6.6)).toBe(6.6);
  });
});

const rows9 = (row: number[]): number[][] => Array.from({ length: 9 }, () => [...row]);
const base = { last: 0.1, avg7: 0.11 };
const keep = (v: number): number => v;

describe('storedSeries', () => {
  it('stores nine rounded rows and the days of history', () => {
    const s = storedSeries({ steps: 480, base, rows: rows9([0.09, 0.10, 0.12]), clip: keep }) as StoredSeries;
    expect(s).toEqual({ last: 0.1, avg7: 0.11, days: 20, q: rows9([0.09, 0.10, 0.12]) });
    const fine = storedSeries({ steps: 47, base, rows: rows9([0.0900004, 0.1000006, 0.12]), clip: keep }) as StoredSeries;
    expect(fine.days).toBe(1);
    expect(fine.q[0]).toEqual([0.09, 0.100001, 0.12]);
  });
  it('refuses a wrong number of rows, a value that is not a number and a median of nothing', () => {
    expect(storedSeries({ steps: 480, base, rows: rows9([0.09, 0.10, 0.12]).slice(1), clip: keep })).toBeNull();
    const bad = rows9([0.09, 0.10, 0.12]);
    (bad[4] as number[])[2] = Number.NaN;
    expect(storedSeries({ steps: 480, base, rows: bad, clip: keep })).toBeNull();
    const two = rows9([0.09, 0.10, 0.12]);
    two[3] = [0.09, 0.10];
    expect(storedSeries({ steps: 480, base, rows: two, clip: keep })).toBeNull();
    expect(storedSeries({ steps: 480, base, rows: rows9([-0.2, -0.1, 0.12]), clip: (v) => clipPrice(v, 0.5) })).toBeNull();
  });
  it('keeps P10 <= P50 <= P90 after the cut', () => {
    const cut = storedSeries({ steps: 480, base, rows: rows9([0.6, 0.7, 0.8]), clip: (v) => clipPrice(v, 0.5) }) as StoredSeries;
    expect(cut.q[0]).toEqual([0.5, 0.5, 0.5]);
    const crossed = storedSeries({ steps: 480, base, rows: rows9([0.11, 0.10, 0.09]), clip: keep }) as StoredSeries;
    expect(crossed.q[0]).toEqual([0.10, 0.10, 0.10]);
  });
});

const stored: StoredSeries = {
  last: 0.1, avg7: 0.11, days: 20,
  q: [[0.09, 0.1, 0.11], [0.09, 0.1, 0.11], [0.095, 0.103, 0.12], [0.09, 0.1, 0.11], [0.09, 0.1, 0.11], [0.09, 0.1, 0.11], [0.09, 0.1, 0.11], [0.09, 0.1, 0.11], [0.08, 0.097, 0.13]],
};

describe('toSeriesForecast, directionOf, lowestAz', () => {
  it('reads the two horizons from the third and the ninth stored row', () => {
    const f = toSeriesForecast(stored, G, 'price');
    expect(f.last).toBe(0.1);
    expect(f.avg7).toBe(0.11);
    expect(f.historyDays).toBe(20);
    expect(f.horizons).toEqual([
      { horizon: '24h', targetAt: G + 86_400, low: 0.095, mid: 0.103, high: 0.12, direction: 'up' },
      { horizon: '7d', targetAt: G + 604_800, low: 0.08, mid: 0.097, high: 0.13, direction: 'down' },
    ]);
    expect(f.path.map((p) => p.step)).toEqual([...PATH_STEPS]);
    expect(f.path[2]).toEqual({ step: 24, low: 0.095, mid: 0.103, high: 0.12 });
  });
  it('calls a price change of more than two percent a direction', () => {
    expect(directionOf('price', 0.103, 0.1)).toBe('up');
    expect(directionOf('price', 0.101, 0.1)).toBe('flat');
    expect(directionOf('price', 0.097, 0.1)).toBe('down');
    expect(directionOf('price', 0.102, 0.1)).toBe('flat');
    expect(directionOf('price', 0.1, 0)).toBe('flat');
  });
  it('calls a score change of one whole point a direction', () => {
    expect(directionOf('score', 7.6, 7)).toBe('up');
    expect(directionOf('score', 7.4, 7)).toBe('flat');
    expect(directionOf('score', 5.5, 7)).toBe('down');
  });
  it('names the AZ with the lowest 24-hour median, then the lowest price now, then the name', () => {
    const az = (name: string, mid24: number, last: number): AzForecast => ({
      ...toSeriesForecast({ ...stored, last, q: stored.q.map((row, i) => (i === 2 ? [mid24, mid24, mid24] : row)) }, G, 'price'),
      az: name, azId: `${name}-id`,
    });
    expect(lowestAz([az('b', 0.2, 0.1), az('a', 0.3, 0.1), az('c', 0.25, 0.1)])).toBe('b');
    expect(lowestAz([az('b', 0.2, 0.15), az('a', 0.2, 0.2), az('c', 0.2, 0.1)])).toBe('c');
    expect(lowestAz([az('b', 0.2, 0.1), az('a', 0.2, 0.1)])).toBe('a');
    expect(lowestAz([])).toBe('');
  });
});

describe('errors of the forecasts', () => {
  it('sums samples into a cell and reads the averages from it', () => {
    const cell = emptyCell();
    addSample(cell, { actual: 0.10, low: 0.09, mid: 0.11, high: 0.12, last: 0.10, avg7: 0.12 });
    addSample(cell, { actual: 0.20, low: 0.09, mid: 0.10, high: 0.12, last: 0.10, avg7: 0.10 });
    const a = accuracyOf(cell, '24h', 'own');
    expect(a.horizon).toBe('24h');
    expect(a.scope).toBe('own');
    expect(a.n).toBe(2);
    expect(a.backtestN).toBe(0);
    expect(a.mape).toBeCloseTo(30, 9);
    expect(a.mapePrev).toBeCloseTo(25, 9);
    expect(a.mapeAvg7).toBeCloseTo(35, 9);
    expect(a.hitRate).toBeCloseTo(0.5, 9);
  });
  it('gives the error in percent of the actual value', () => {
    expect(apePct(0.11, 0.10)).toBeCloseTo(10, 9);
    expect(apePct(0.05, 0.10)).toBeCloseTo(50, 9);
  });
  it('does not add a sample whose actual value is 0 or not a number', () => {
    const cell = emptyCell();
    addSample(cell, { actual: 0, low: 0.09, mid: 0.11, high: 0.12, last: 0.10, avg7: 0.12 });
    addSample(cell, { actual: Number.NaN, low: 0.09, mid: 0.11, high: 0.12, last: 0.10, avg7: 0.12 });
    addSample(cell, { actual: 0.1, low: 0.09, mid: Number.NaN, high: 0.12, last: 0.10, avg7: 0.12 });
    expect(cell).toEqual(emptyCell());
  });
  it('counts backtest samples apart', () => {
    const cell = emptyCell();
    addSample(cell, { actual: 0.10, low: 0.09, mid: 0.11, high: 0.12, last: 0.10, avg7: 0.12 }, true);
    addSample(cell, { actual: 0.10, low: 0.09, mid: 0.11, high: 0.12, last: 0.10, avg7: 0.12 });
    expect(cell.n).toBe(2);
    expect(cell.bt).toBe(1);
    expect(accuracyOf(cell, '7d', 'group').backtestN).toBe(1);
  });
  it('merges two cells without changing either', () => {
    const a = emptyCell();
    const b = emptyCell();
    addSample(a, { actual: 0.10, low: 0.09, mid: 0.11, high: 0.12, last: 0.10, avg7: 0.12 }, true);
    addSample(b, { actual: 0.20, low: 0.09, mid: 0.10, high: 0.12, last: 0.10, avg7: 0.10 });
    const before = JSON.stringify([a, b]);
    const merged = mergeCells(a, b);
    expect(merged.n).toBe(2);
    expect(merged.bt).toBe(1);
    expect(merged.hits).toBe(1);
    expect(accuracyOf(merged, '24h', 'group').mape).toBeCloseTo(30, 9);
    expect(JSON.stringify([a, b])).toBe(before);
  });
  it('reads zeros, not NaN, from a cell without samples', () => {
    expect(accuracyOf(emptyCell(), '24h', 'own')).toEqual({ horizon: '24h', scope: 'own', n: 0, backtestN: 0, mape: 0, mapePrev: 0, mapeAvg7: 0, hitRate: 0 });
  });
});

describe('priceStats', () => {
  it('describes a price that did not move in 90 days', () => {
    expect(priceStats([[G - 90 * DAY, 0.10]], G)).toEqual({ min90: 0.10, max90: 0.10, avg90: 0.10, change7dPct: 0, change30dPct: 0, changes30d: 0 });
  });
  it('has no change over a time the history does not reach', () => {
    const s = priceStats([[G - 5 * DAY, 0.10], [G - DAY, 0.12]], G);
    expect(s?.change7dPct).toBeNull();
    expect(s?.change30dPct).toBeNull();
    expect(s?.min90).toBe(0.10);
    expect(s?.max90).toBe(0.12);
    expect(s?.avg90).toBeCloseTo(0.104, 9);
    expect(s?.changes30d).toBe(1);
  });
  it('counts the changes of the last 30 days and uses the value in effect when the 90 days began', () => {
    const points: SeriesPoint[] = [[G - 120 * DAY, 0.30], [G - 60 * DAY, 0.20], [G - 20 * DAY, 0.10], [G - 10 * DAY, 0.10], [G - 2 * DAY, 0.11]];
    const s = priceStats(points, G);
    expect(s?.max90).toBe(0.30);
    expect(s?.min90).toBe(0.10);
    expect(s?.changes30d).toBe(2);
    expect(s?.change7dPct).toBe(10);
    expect(s?.change30dPct).toBe(-45);
  });
  it('gives nothing without a value at the time', () => {
    expect(priceStats([], G)).toBeNull();
  });
});

// 2026-12-07 00:00 UTC is a Monday
const MONDAY = Date.UTC(2026, 11, 7) / 1000;

describe('scoreProfile, shiftProfile', () => {
  it('gives no cells for under 14 days', () => {
    expect(scoreProfile([[MONDAY - DAY, 3]], MONDAY, MONDAY + 13 * DAY)).toEqual({ days: 13, cells: null });
  });
  it('counts only the days the series has a value', () => {
    expect(scoreProfile([[MONDAY + 20 * DAY, 3]], MONDAY, MONDAY + 30 * DAY)).toEqual({ days: 10, cells: null });
    expect(scoreProfile([], MONDAY, MONDAY + 30 * DAY)).toEqual({ days: 0, cells: null });
  });
  it('averages by weekday and hour in UTC, Monday 00:00 first', () => {
    const points: SeriesPoint[] = [
      [MONDAY - DAY, 3], [MONDAY, 9], [MONDAY + HOUR, 3], [MONDAY + 7 * DAY, 9], [MONDAY + 7 * DAY + HOUR, 3],
    ];
    const { days, cells } = scoreProfile(points, MONDAY, MONDAY + 14 * DAY);
    expect(days).toBe(14);
    expect(cells).toHaveLength(168);
    expect(cells?.[0]).toBe(9);
    expect(cells?.[1]).toBe(3);
    expect(cells?.every((v) => v === 3 || v === 9)).toBe(true);
  });
  it('averages the hours of a cell', () => {
    const points: SeriesPoint[] = [[MONDAY - DAY, 4], [MONDAY + 7 * DAY, 7]];
    const { cells } = scoreProfile(points, MONDAY, MONDAY + 14 * DAY);
    expect(cells?.[0]).toBe(5.5);
    expect(cells?.[167]).toBe(5.5);
  });
  it('moves the cells to another time zone', () => {
    const cells = Array.from({ length: 168 }, (_, i) => i);
    const kst = shiftProfile(cells, 9);
    expect(kst).toHaveLength(168);
    expect(kst[9]).toBe(cells[0]);
    expect(kst[0]).toBe(cells[159]);
    expect(shiftProfile(cells, -8)[0]).toBe(cells[8]);
    expect(shiftProfile(cells, 0)).toEqual(cells);
  });
});

describe('adviceHit, isStale', () => {
  it('counts a recommended AZ whose price was within half a percent of the lowest', () => {
    expect(adviceHit({ a: 0.10, b: 0.1004 }, 'b')).toBe(true);
    expect(adviceHit({ a: 0.10, b: 0.11 }, 'b')).toBe(false);
    expect(adviceHit({ a: 0.10, b: 0.11 }, 'a')).toBe(true);
    expect(adviceHit({ a: 0.10 }, 'c')).toBe(false);
    expect(adviceHit({}, 'a')).toBe(false);
  });
  it('calls a forecast old after three hours', () => {
    expect(isStale(G, G + 10_800)).toBe(false);
    expect(isStale(G, G + 10_801)).toBe(true);
  });
});

describe('series ids and sample keys', () => {
  it('names a series by region, type and AZ, or by region and score configuration', async () => {
    const { configKey, pairKey, priceSeriesId, scoreSeriesId } = await import('./forecast.js');
    expect(priceSeriesId('us-east-1', 'g6.xlarge', 'us-east-1a')).toBe('p|us-east-1|g6.xlarge|us-east-1a');
    expect(scoreSeriesId('us-east-1', 't:g6.xlarge')).toBe('s|us-east-1|t:g6.xlarge');
    expect(pairKey('us-east-1', 'g6.xlarge')).toBe('us-east-1|g6.xlarge');
    expect(configKey('us-east-1', 't:g6.xlarge')).toBe('us-east-1|t:g6.xlarge');
  });
});
