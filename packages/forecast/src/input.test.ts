import { describe, expect, it } from 'vitest';
import { priceStats } from '@spot-monitor/shared';
import { buildExplainInput } from './input.js';
import { G, SPEC, summaryOf } from './testing/fixtures.js';

const NAMES = ['ap-northeast-2a', 'ap-northeast-2b', 'ap-northeast-2c', 'ap-northeast-2d'];
const statsFor = (names: string[]) => Object.fromEntries(names.map((n, i) => [n, priceStats([[G - 90 * 86_400, 0.3 + i * 0.01], [G - 86_400, 0.31 + i * 0.012]], G)]));

describe('buildExplainInput', () => {
  it('gives one entry per AZ with the three quantiles of both horizons', () => {
    const summary = summaryOf(NAMES);
    const input = buildExplainInput({ summary, spec: SPEC, onDemand: 1.2021, interruption: 1, stats: statsFor(NAMES) });
    expect(input.type).toBe('g6.xlarge');
    expect(input.region).toBe('ap-northeast-2');
    expect(input.azs.map((a) => a.az)).toEqual(NAMES);
    const first = input.azs[0]!;
    const source = summary.price!.azs[0]!;
    expect(first.h24).toEqual([source.horizons[0]!.low, source.horizons[0]!.mid, source.horizons[0]!.high]);
    expect(first.h7d).toEqual([source.horizons[1]!.low, source.horizons[1]!.mid, source.horizons[1]!.high]);
    expect(first.direction24).toBe(source.horizons[0]!.direction);
    expect(first.direction7d).toBe(source.horizons[1]!.direction);
    expect(first.last).toBe(0.31);
    expect(first.historyDays).toBe(60);
    expect(first.savingsPct).toBe(74.2);
    expect(first.stats?.changes30d).toBe(1);
    expect(input.spec).toEqual({ vcpu: 4, memGiB: 16, gpu: '1 x NVIDIA L4' });
    expect(input.onDemand).toBe(1.2021);
    expect(input.interruption).toBe('5-10%');
    expect(input.score).toEqual({ last: 7, h24: [6, 7, 8], h7d: [6, 7, 8], historyDays: 0 });
    expect(input.accuracy).toEqual(summary.accuracy.price);
  });
  it('has no saving without an On-Demand price, no score without a score forecast and no GPU for a general type', () => {
    const summary = { ...summaryOf(NAMES), score: null };
    const input = buildExplainInput({ summary, spec: { ...SPEC, gpu: null }, onDemand: null, interruption: null, stats: {} });
    expect(input.azs.every((a) => a.savingsPct === null && a.stats === null)).toBe(true);
    expect(input.score).toBeNull();
    expect(input.onDemand).toBeNull();
    expect(input.interruption).toBeNull();
    expect(input.spec.gpu).toBeNull();
  });
  it('has no AZ entries without a price forecast', () => {
    expect(buildExplainInput({ summary: { ...summaryOf(NAMES), price: null }, spec: SPEC, onDemand: 1, interruption: 0, stats: {} }).azs).toEqual([]);
  });
  it('stays under 12,000 characters as JSON, also with six AZs', () => {
    const four = buildExplainInput({ summary: summaryOf(NAMES), spec: SPEC, onDemand: 1.2021, interruption: 1, stats: statsFor(NAMES) });
    expect(JSON.stringify(four).length).toBeLessThanOrEqual(12_000);
    const six = [...NAMES, 'ap-northeast-2e', 'ap-northeast-2f'];
    expect(JSON.stringify(buildExplainInput({ summary: summaryOf(six), spec: SPEC, onDemand: 1.2021, interruption: 1, stats: statsFor(six) })).length).toBeLessThanOrEqual(12_000);
  });
});
