import type { ForecastAccuracy, ForecastSummary, Horizon } from '@spot-monitor/shared';
import { describe, expect, it } from 'vitest';
import { accuracyGroups } from './accuracy.js';

const row = (horizon: Horizon, mape: number, mapePrev: number, mapeAvg7: number, over: Partial<ForecastAccuracy> = {}): ForecastAccuracy => ({ horizon, scope: 'own', n: 100, backtestN: 0, mape, mapePrev, mapeAvg7, hitRate: 0.8, ...over });
const summary = (price: ForecastAccuracy[], score: ForecastAccuracy[] = []) => ({ accuracy: { price, score } }) as unknown as ForecastSummary;
const verdictOf = (mape: number, prev: number, avg7: number) => accuracyGroups(summary([row('24h', mape, prev, avg7)]))[0]?.verdict;

describe('accuracyGroups', () => {
  it('is empty without a summary or without samples', () => {
    expect(accuracyGroups(null)).toEqual([]);
    expect(accuracyGroups(summary([row('24h', 1, 2, 3, { n: 0 })]))).toEqual([]);
  });
  it('compares the model with the better of the two simple forecasts', () => {
    expect(verdictOf(1.1, 1.7, 5.4)).toBe('better');
    expect(verdictOf(14.1, 13.3, 25.1)).toBe('worse');
    expect(verdictOf(5, 9, 4)).toBe('worse');
  });
  it('calls two errors the same when the screen shows the same number for them', () => {
    expect(verdictOf(1.04, 1.01, 5)).toBe('same');
    expect(verdictOf(1.01, 1.04, 5)).toBe('same');
    expect(verdictOf(1.04, 1.06, 5)).toBe('better');
  });
  it('gives the bars of one kind one scale: the longest is the largest error of both horizons', () => {
    const groups = accuracyGroups(summary([row('24h', 1, 2, 5), row('7d', 4, 8, 10)], [row('24h', 20, 15, 40)]));
    expect(groups.map((g) => [g.kind, g.horizon])).toEqual([['price', '24h'], ['price', '7d'], ['score', '24h']]);
    expect(groups[0]!.bars.map((b) => [b.id, b.share])).toEqual([['model', 0.1], ['prev', 0.2], ['avg7', 0.5]]);
    expect(groups[1]!.bars.at(-1)!.share).toBe(1);
    expect(groups[2]!.bars.at(-1)!.share).toBe(1);
  });
  it('has bars without a length when no forecast was off', () => {
    const [group] = accuracyGroups(summary([row('24h', 0, 0, 0)]));
    expect(group!.bars.map((b) => b.share)).toEqual([0, 0, 0]);
    expect(group!.verdict).toBe('same');
  });
  it('counts the samples of the backtest apart: they are no forecasts this site has shown', () => {
    const groups = accuracyGroups(summary([row('24h', 1, 2, 3), row('7d', 1, 2, 3, { n: 120, backtestN: 90 })]));
    expect(groups.map((g) => [g.n, g.backtestN])).toEqual([[100, 0], [120, 90]]);
  });
  it('leaves out a row with a value that is not a number', () => {
    expect(accuracyGroups(summary([row('24h', Number.NaN, 1, 2), row('7d', 1, 2, 3)])).map((g) => g.horizon)).toEqual(['7d']);
  });
});
