import { describe, expect, it } from 'vitest';
import { PATH_STEPS, configKey, pairKey, priceSeriesId, scoreSeriesId } from '@spot-monitor/shared';
import type { AccuracyFile, AzStatus, EvalCell, RegionForecast, StoredSeries } from '@spot-monitor/shared';
import { buildSummary } from './summary.js';

const G = 1_800_000_000;
const R = 'us-east-1';
const T = 'g6.xlarge';
const series = (last: number, at?: number): StoredSeries => ({
  last, avg7: last, days: 30, q: PATH_STEPS.map(() => [last * 0.9, last * 1.05, last * 1.2]), ...(at === undefined ? {} : { at }),
});
const az = (name: string, spot: number | null): AzStatus => ({ az: name, azId: `use1-${name.slice(-1)}`, spot, spotAt: G, score: null, scoreAt: null }) as AzStatus;
const forecast = (over: Partial<RegionForecast> = {}): RegionForecast => ({
  region: R, generatedAt: G, model: 'chronos-3-base@test',
  prices: { [T]: { 'us-east-1b': series(0.4), 'us-east-1a': series(0.5), 'us-east-1c': series(0.3, G - 7200) } },
  scores: { 't:g6.xlarge': { last: 7, avg7: 6.4, days: 2, q: PATH_STEPS.map(() => [6, 7, 9]) } },
  skipped: { [priceSeriesId(R, T, 'us-east-1d')]: 'short' },
  ...over,
});
const status = { scoreConfigId: 't:g6.xlarge', azs: [az('us-east-1a', 0.5), az('us-east-1b', 0.4), az('us-east-1c', 0.3), az('us-east-1d', 0.6), az('us-east-1e', null)] };
const base = { type: T, region: R, forecast: forecast(), status, scoreConfigs: { 't:g6.xlarge': { kind: 'type' as const } }, accuracy: null, gpu: true, explanation: null };
const cell = (n: number): EvalCell => ({ n, ape: n * 4, apePrev: n * 5, apeAvg7: n * 6, hits: n * 0.75, bt: 0 });

describe('buildSummary', () => {
  it('gives the price forecast of every AZ by name, with the AZ ids of the snapshot and the lowest 24-hour median', () => {
    const s = buildSummary(base);
    expect(s).toMatchObject({ type: T, region: R, model: 'chronos-3-base@test', explanation: null, scoreMissing: null });
    expect(s.price?.azs.map((a) => [a.az, a.azId, a.last, a.historyDays])).toEqual([
      ['us-east-1a', 'use1-a', 0.5, 30], ['us-east-1b', 'use1-b', 0.4, 30], ['us-east-1c', 'use1-c', 0.3, 30],
    ]);
    expect(s.price?.lowestAz).toBe('us-east-1c');
    const b = s.price!.azs[1]!;
    expect(b.horizons.map((h) => [h.horizon, h.targetAt, h.mid])).toEqual([['24h', G + 86_400, 0.4 * 1.05], ['7d', G + 604_800, 0.4 * 1.05]]);
    expect(b.path).toHaveLength(PATH_STEPS.length);
  });
  it('counts the target times of a value carried over from its own forecast time', () => {
    const c = buildSummary(base).price!.azs[2]!;
    expect(c.horizons.map((h) => h.targetAt)).toEqual([G - 7200 + 86_400, G - 7200 + 604_800]);
  });
  it('says when the oldest price forecast of the type was made, and when the object was made for a type without one', () => {
    expect(buildSummary(base).generatedAt).toBe(G - 7200);
    const carried = forecast({ prices: { [T]: { 'us-east-1a': series(0.5, G - 3600), 'us-east-1b': series(0.4, G - 3600) } } });
    expect(buildSummary({ ...base, forecast: carried }).generatedAt).toBe(G - 3600);
    expect(buildSummary({ ...base, forecast: forecast({ prices: { [T]: { 'us-east-1a': series(0.5) } } }) }).generatedAt).toBe(G);
    expect(buildSummary({ ...base, forecast: forecast({ prices: {} }) }).generatedAt).toBe(G);
  });
  it('lists an AZ that has a price and no forecast with the reason, and leaves out one without a price', () => {
    expect(buildSummary(base).price?.skipped).toEqual([{ az: 'us-east-1d', reason: 'short' }]);
  });
  it('has no price forecast for a type the object does not hold', () => {
    const s = buildSummary({ ...base, type: 'm7g.large', status: { scoreConfigId: null, azs: [az('us-east-1a', 0.03)] } });
    expect(s.price).toBeNull();
    expect(s.score).toBeNull();
    expect(s.scoreMissing).toBe('no-config');
    expect(s.accuracy).toEqual({ price: [], score: [] });
  });
  it('keeps a type whose AZs were all left out, with the reasons', () => {
    const s = buildSummary({ ...base, forecast: forecast({ prices: {}, skipped: { [priceSeriesId(R, T, 'us-east-1a')]: 'value', [priceSeriesId(R, T, 'us-east-1d')]: 'engine' } }) });
    expect(s.price).toEqual({ azs: [], lowestAz: '', skipped: [{ az: 'us-east-1a', reason: 'value' }, { az: 'us-east-1d', reason: 'engine' }] });
  });
  it('gives the score forecast of the configuration the type belongs to', () => {
    const s = buildSummary({ ...base, scoreConfigs: { 't:g6.xlarge': { kind: 'family' } } });
    expect(s.score).toMatchObject({ configId: 't:g6.xlarge', kind: 'family', last: 7, historyDays: 2 });
    expect(s.score?.horizons.map((h) => [h.low, h.mid, h.high, h.direction])).toEqual([[6, 7, 9, 'flat'], [6, 7, 9, 'flat']]);
  });
  it('says why a score forecast is missing', () => {
    expect(buildSummary({ ...base, forecast: forecast({ scores: {}, skipped: { [scoreSeriesId(R, 't:g6.xlarge')]: 'engine' } }) }).scoreMissing).toBe('engine');
    expect(buildSummary({ ...base, forecast: forecast({ scores: {}, skipped: {} }) }).scoreMissing).toBe('short');
    expect(buildSummary({ ...base, status: null }).scoreMissing).toBe('no-config');
    expect(buildSummary({ ...base, status: null }).price?.azs.map((a) => a.azId)).toEqual(['', '', '']);
  });
  it('reads the errors of the series itself with 20 samples or more, else those of its group', () => {
    const accuracy: AccuracyFile = {
      builtAt: G,
      price: { own: { [pairKey(R, T)]: { '24h': cell(20), '7d': cell(19) } }, gpu: { '24h': cell(900), '7d': cell(800) }, general: { '24h': cell(5000) } },
      score: { own: { [configKey(R, 't:g6.xlarge')]: { '24h': cell(3) } }, all: { '24h': cell(100) } },
      advice: {},
    };
    const gpu = buildSummary({ ...base, accuracy });
    expect(gpu.accuracy.price.map((a) => [a.horizon, a.scope, a.n, a.mape])).toEqual([['24h', 'own', 20, 4], ['7d', 'group', 800, 4]]);
    expect(gpu.accuracy.score.map((a) => [a.horizon, a.scope, a.n])).toEqual([['24h', 'group', 100]]);
    const general = buildSummary({ ...base, accuracy, gpu: false, type: 'm7g.large', forecast: forecast({ prices: { 'm7g.large': { 'us-east-1a': series(0.03) } } }) });
    expect(general.accuracy.price.map((a) => [a.horizon, a.scope, a.n])).toEqual([['24h', 'group', 5000]]);
  });
  it('passes the explanation on', () => {
    const explanation = { madeAt: G + 60, basedOn: G, recommendedAz: 'us-east-1c', confidence: 'low' as const, summary: { ko: '추정', en: 'estimate' }, rationale: { ko: '추정', en: 'estimate' } };
    expect(buildSummary({ ...base, explanation }).explanation).toEqual(explanation);
  });
});
