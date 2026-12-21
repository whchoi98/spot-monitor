import { describe, expect, it } from 'vitest';
import { accuracyOf, emptyCell } from '@spot-monitor/shared';
import type { EvalCell, EvalDay, SeriesPoint, StoredSeries } from '@spot-monitor/shared';
import { BACKTEST_CUT_SEC, adviceCells, backtestSeries, configKey, dueSamples, mergeEvalDay, pairKey, rollup } from './evaluate.js';
import type { Sample } from './evaluate.js';

const M = 1_800_000_000;
const HOUR = 3600;
const DAY = 86_400;

const stored: StoredSeries = {
  last: 0.1, avg7: 0.12, days: 30,
  q: [[0.09, 0.1, 0.11], [0.09, 0.1, 0.11], [0.09, 0.11, 0.12], [0.09, 0.1, 0.11], [0.09, 0.1, 0.11], [0.09, 0.1, 0.11], [0.09, 0.1, 0.11], [0.09, 0.1, 0.11], [0.08, 0.13, 0.2]],
};
const never = (): boolean => false;

describe('keys', () => {
  it('names a type of a region and a score configuration of a region', () => {
    expect(BACKTEST_CUT_SEC).toBe(604_800);
    expect(pairKey('us-east-1', 'g6e.xlarge')).toBe('us-east-1|g6e.xlarge');
    expect(configKey('us-east-1', 'f:m7g')).toBe('us-east-1|f:m7g');
  });
});

describe('dueSamples', () => {
  const points: SeriesPoint[] = [[M - 10 * DAY, 0.1], [M + 12 * HOUR, 0.105], [M + 3 * DAY, 0.15]];
  it('gives the 24-hour sample once 24 hours have passed, and not the 7-day one', () => {
    expect(dueSamples(points, stored, M, M + DAY, never)).toEqual([
      { horizon: '24h', sample: { actual: 0.105, low: 0.09, mid: 0.11, high: 0.12, last: 0.1, avg7: 0.12 } },
    ]);
  });
  it('gives nothing a second before', () => {
    expect(dueSamples(points, stored, M, M + DAY - 1, never)).toEqual([]);
  });
  it('gives only the 7-day sample when the 24-hour one is done', () => {
    expect(dueSamples(points, stored, M, M + 7 * DAY, (h) => h === '24h')).toEqual([
      { horizon: '7d', sample: { actual: 0.15, low: 0.08, mid: 0.13, high: 0.2, last: 0.1, avg7: 0.12 } },
    ]);
    expect(dueSamples(points, stored, M, M + 7 * DAY, never).map((s) => s.horizon)).toEqual(['24h', '7d']);
  });
  it('takes the value in effect at the target time, not a change one second later', () => {
    const late: SeriesPoint[] = [[M - DAY, 0.1], [M + DAY + 1, 0.5]];
    expect(dueSamples(late, stored, M, M + 2 * DAY, never)[0]?.sample.actual).toBe(0.1);
    const onTime: SeriesPoint[] = [[M - DAY, 0.1], [M + DAY, 0.5]];
    expect(dueSamples(onTime, stored, M, M + 2 * DAY, never)[0]?.sample.actual).toBe(0.5);
  });
  it('gives nothing without a point at or before the target time', () => {
    expect(dueSamples([[M + DAY + 1, 0.5]], stored, M, M + 2 * DAY, never)).toEqual([]);
    expect(dueSamples([], stored, M, M + 2 * DAY, never)).toEqual([]);
  });
});

describe('backtestSeries', () => {
  const asOf = M + 30 * DAY;
  it('reads nothing after the cut, seven days before', () => {
    const points: SeriesPoint[] = [[asOf - 20 * DAY, 0.3], [asOf - 3 * DAY, 0.5]];
    const b = backtestSeries(points, asOf);
    expect(b?.cut).toBe(asOf - 7 * DAY);
    expect(b?.values.at(-1)).toBe(0.3);
    expect(b?.values.every((v) => v === 0.3)).toBe(true);
    expect(b?.values).toHaveLength(13 * 24 + 1);
    expect(b?.base).toEqual({ last: 0.3, avg7: 0.3 });
  });
  it('gives nothing for under five steps before the cut', () => {
    expect(backtestSeries([[asOf - 7 * DAY - 3 * HOUR, 0.3]], asOf)).toBeNull();
    expect(backtestSeries([[asOf - 7 * DAY - 4 * HOUR, 0.3]], asOf)?.values).toHaveLength(5);
    expect(backtestSeries([[asOf - 2 * DAY, 0.3]], asOf)).toBeNull();
  });
  it('ends the grid at the full hour of the cut', () => {
    const b = backtestSeries([[asOf - 20 * DAY, 0.3], [asOf - 7 * DAY - 1800, 0.4]], asOf + 1799);
    expect(b?.cut).toBe(asOf - 7 * DAY);
    expect(b?.values.slice(-2)).toEqual([0.3, 0.4]);
  });
});

const sample = (actual: number, mid: number): Sample => ({ actual, low: 0.09, mid, high: 0.12, last: 0.1, avg7: 0.1 });

describe('mergeEvalDay', () => {
  it('sums the samples of one series and horizon into one cell', () => {
    const day = mergeEvalDay(null, M, [
      { kind: 'price', key: 'r|a', horizon: '24h', sample: sample(0.1, 0.11) },
      { kind: 'price', key: 'r|a', horizon: '24h', sample: sample(0.2, 0.1) },
      { kind: 'price', key: 'r|b', horizon: '24h', sample: sample(0.1, 0.1) },
      { kind: 'score', key: 'r|f:m7g', horizon: '24h', sample: { actual: 8, low: 6, mid: 7, high: 9, last: 7, avg7: 7 }, backtest: true },
    ]);
    expect(day.madeAt).toBe(M);
    expect(Object.keys(day.price)).toEqual(['r|a', 'r|b']);
    expect(day.price['r|a']?.['24h']?.n).toBe(2);
    expect(accuracyOf(day.price['r|a']?.['24h'] as EvalCell, '24h', 'own').mape).toBeCloseTo(30, 9);
    expect(day.price['r|b']?.['24h']?.n).toBe(1);
    expect(day.score['r|f:m7g']?.['24h']).toMatchObject({ n: 1, hits: 1, bt: 1 });
  });
  it('does not change a cell that is already there (a second run on the same day)', () => {
    const first = mergeEvalDay(null, M, [{ kind: 'price', key: 'r|a', horizon: '24h', sample: sample(0.1, 0.11) }]);
    const before = JSON.stringify(first);
    const second = mergeEvalDay(first, M, [
      { kind: 'price', key: 'r|a', horizon: '24h', sample: sample(0.1, 0.11) },
      { kind: 'price', key: 'r|a', horizon: '24h', sample: sample(0.3, 0.11) },
    ]);
    expect(JSON.stringify(second)).toBe(before);
    expect(JSON.stringify(first)).toBe(before);
  });
  it('adds the 7-day cell beside a 24-hour cell', () => {
    const first = mergeEvalDay(null, M, [{ kind: 'price', key: 'r|a', horizon: '24h', sample: sample(0.1, 0.11) }]);
    const later = mergeEvalDay(first, M, [{ kind: 'price', key: 'r|a', horizon: '7d', sample: sample(0.2, 0.1) }]);
    expect(Object.keys(later.price['r|a'] ?? {}).sort()).toEqual(['24h', '7d']);
    expect(later.price['r|a']?.['24h']).toEqual(first.price['r|a']?.['24h']);
    expect(later.price['r|a']?.['7d']?.n).toBe(1);
    expect(first.price['r|a']?.['7d']).toBeUndefined();
  });
  it('leaves out a sample that cannot be counted', () => {
    const day = mergeEvalDay(null, M, [{ kind: 'price', key: 'r|a', horizon: '24h', sample: sample(0, 0.11) }]);
    expect(day.price).toEqual({});
  });
});

const dayOf = (madeAt: number, key: string, actual: number, mid: number): EvalDay =>
  mergeEvalDay(null, madeAt, [{ kind: 'price', key, horizon: '24h', sample: sample(actual, mid) }]);
const isGpu = (key: string): boolean => key.endsWith('|g6.xlarge');

describe('rollup', () => {
  const now = M + 100 * DAY;
  it('sums by series and by group, and leaves out days older than 90', () => {
    const days = [
      dayOf(now - 91 * DAY, 'r|g6.xlarge', 0.1, 0.2),
      dayOf(now - 90 * DAY, 'r|g6.xlarge', 0.1, 0.11),
      dayOf(now - 2 * DAY, 'r|g6.xlarge', 0.2, 0.1),
      dayOf(now - 2 * DAY, 'r|m7g.large', 0.1, 0.1),
    ];
    const file = rollup(days, null, isGpu, now);
    expect(file.builtAt).toBe(now);
    expect(file.price.own['r|g6.xlarge']?.['24h']?.n).toBe(2);
    expect(accuracyOf(file.price.own['r|g6.xlarge']?.['24h'] as EvalCell, '24h', 'own').mape).toBeCloseTo(30, 9);
    expect(file.price.own['r|m7g.large']?.['24h']?.n).toBe(1);
    expect(file.price.gpu['24h']?.n).toBe(2);
    expect(file.price.general['24h']?.n).toBe(1);
    expect(file.price.gpu['7d']).toBeUndefined();
    expect(file.score).toEqual({ own: {}, all: {} });
    expect(file.advice).toEqual({});
  });
  it('adds the cells of the backtest with their backtest counts', () => {
    const backtest = mergeEvalDay(null, now - DAY, [
      { kind: 'price', key: 'r|g6.xlarge', horizon: '24h', sample: sample(0.1, 0.11), backtest: true },
      { kind: 'price', key: 'r|g6.xlarge', horizon: '7d', sample: sample(0.1, 0.11), backtest: true },
      { kind: 'score', key: 'r|f:m7g', horizon: '24h', sample: { actual: 8, low: 6, mid: 7, high: 9, last: 7, avg7: 7 }, backtest: true },
    ]);
    const file = rollup([dayOf(now - 2 * DAY, 'r|g6.xlarge', 0.2, 0.1)], backtest, isGpu, now);
    expect(file.price.own['r|g6.xlarge']?.['24h']).toMatchObject({ n: 2, bt: 1 });
    expect(file.price.gpu['24h']).toMatchObject({ n: 2, bt: 1 });
    expect(file.price.gpu['7d']).toMatchObject({ n: 1, bt: 1 });
    expect(file.score.own['r|f:m7g']?.['24h']).toMatchObject({ n: 1, bt: 1 });
    expect(file.score.all['24h']).toMatchObject({ n: 1, bt: 1 });
  });
  it('is empty without days and holds no NaN', () => {
    const file = rollup([], null, isGpu, now);
    expect(file).toEqual({ builtAt: now, price: { own: {}, gpu: {}, general: {} }, score: { own: {}, all: {} }, advice: {} });
    expect(JSON.stringify(rollup([dayOf(now - DAY, 'r|a', 0.1, 0.1)], null, isGpu, now))).not.toMatch(/NaN|null/);
    expect(accuracyOf(file.price.gpu['24h'] ?? emptyCell(), '24h', 'group').mape).toBe(0);
  });
  it('sums the rest of a list with a day missing, without changing the days', () => {
    const days = [dayOf(now - 5 * DAY, 'r|a', 0.1, 0.11), dayOf(now - 3 * DAY, 'r|a', 0.1, 0.11)];
    const before = JSON.stringify(days);
    expect(rollup(days, null, isGpu, now).price.own['r|a']?.['24h']?.n).toBe(2);
    expect(JSON.stringify(days)).toBe(before);
  });
});

describe('adviceCells', () => {
  const azs = ['a', 'b', 'c'];
  const prices: Record<string, number> = { a: 0.1, b: 0.1004, c: 0.2 };
  const actualAt = (az: string): number | null => prices[az] ?? null;
  it('counts a recommended AZ within half a percent of the lowest price, and the AZ that was lowest when it was made', () => {
    const cells = adviceCells(
      [
        { basedOn: M, recommendedAz: 'b', lowestNowAz: 'c' },
        { basedOn: M + DAY, recommendedAz: 'c', lowestNowAz: 'a' },
      ],
      actualAt, azs, M + 2 * DAY,
    );
    expect(cells).toEqual({ '24h': { n: 2, hits: 1, baseHits: 1 } });
  });
  it('counts both horizons once they are due', () => {
    const cells = adviceCells([{ basedOn: M, recommendedAz: 'a', lowestNowAz: 'a' }], actualAt, azs, M + 7 * DAY);
    expect(cells).toEqual({ '24h': { n: 1, hits: 1, baseHits: 1 }, '7d': { n: 1, hits: 1, baseHits: 1 } });
  });
  it('does not count an item whose target time is still ahead or an AZ without an actual price', () => {
    expect(adviceCells([{ basedOn: M, recommendedAz: 'a', lowestNowAz: 'a' }], actualAt, azs, M + DAY - 1)).toEqual({});
    expect(adviceCells([{ basedOn: M, recommendedAz: 'a', lowestNowAz: 'a' }], actualAt, [...azs, 'd'], M + DAY)).toEqual({});
    expect(adviceCells([], actualAt, azs, M + DAY)).toEqual({});
  });
  it('asks for the price at the target time', () => {
    const asked: Array<[string, number]> = [];
    adviceCells([{ basedOn: M, recommendedAz: 'a', lowestNowAz: 'a' }], (az, t) => { asked.push([az, t]); return 0.1; }, ['a'], M + DAY);
    expect(asked).toEqual([['a', M + DAY]]);
  });
});
