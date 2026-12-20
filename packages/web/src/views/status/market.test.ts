import type { AzStatus, RegionSnapshot } from '@spot-monitor/shared';
import { describe, expect, it } from 'vitest';
import { catalogOf, L40S, snapshotOf, spec, typeStatus } from '../../testing/status.js';
import { breadth, gpuTypeNames, groupChanges, movers, quotesOf, spotIndex, type TypeQuote } from './market.js';

const R = 'us-east-1';
/** One AZ with the price now, 24 hours ago and 7 days ago. */
const azp = (spot: number | null, spot1d?: number | null, spot7d?: number | null, name = 'us-east-1a'): AzStatus => ({
  az: name, azId: `${name}-id`, spot, spotAt: spot == null ? null : 1, score: null, scoreAt: null,
  ...(spot1d === undefined ? {} : { spot1d }), ...(spot7d === undefined ? {} : { spot7d }),
});
const catalog = catalogOf([
  spec('m7g.large', 2, 8), spec('m7g.xlarge', 4, 16), spec('c6g.large', 2, 4), spec('r7g.large', 2, 16),
  spec('g6e.4xlarge', 16, 128, L40S), spec('g5.12xlarge', 48, 192, { ...L40S, name: 'A10G' }), spec('p5.48xlarge', 192, 2048, { ...L40S, name: 'H100' }),
]);
const snap = (types: Array<[type: string, az: AzStatus, od?: number | null]>): RegionSnapshot =>
  snapshotOf(R, types.map(([type, a, od]) => typeStatus(type, [a], od === undefined ? {} : { od })));
/** Quotes with the given 24-hour changes, on general types named t0, t1, ... of family `m7g`. */
const withChanges = (changes: Array<number | null>): TypeQuote[] =>
  changes.map((change, i) => ({ spec: spec(`m7g.t${i}`, 2, 8), summary: {} as TypeQuote['summary'], change }));

describe('quotesOf', () => {
  const s = snap([['m7g.large', azp(0.03, 0.02, 0.04)], ['g6e.4xlarge', azp(1, 1, 2)], ['zz9.large', azp(1, 1, 1)]]);

  it('lists the types of one kind that the catalog knows, with the change of the chosen period', () => {
    expect(quotesOf(s, catalog, 'general', '1d').map((q) => [q.spec.type, q.change])).toEqual([['m7g.large', 50]]);
    expect(quotesOf(s, catalog, 'general', '7d').map((q) => [q.spec.type, q.change])).toEqual([['m7g.large', -25]]);
    expect(quotesOf(s, catalog, 'gpu', '7d').map((q) => [q.spec.type, q.change])).toEqual([['g6e.4xlarge', -50]]);
  });
  it('has no change, not a zero, for a snapshot without earlier prices', () => {
    const old = snap([['m7g.large', azp(0.03)]]);
    expect(quotesOf(old, catalog, 'general', '1d').map((q) => q.change)).toEqual([null]);
  });
});

describe('spotIndex', () => {
  it('is the median of the lowest Spot price as a percentage of On-Demand, with one decimal', () => {
    const s = snap([['m7g.large', azp(0.2, 0.2)], ['m7g.xlarge', azp(0.3, 0.2)], ['c6g.large', azp(0.6, 0.6)]]);
    expect(spotIndex(s, catalog, 'all')).toEqual({ value: 30, change: 10, count: 3 });
  });
  it('takes the middle of the two middle values for an even count', () => {
    const s = snap([['m7g.large', azp(0.2)], ['m7g.xlarge', azp(0.31)]]);
    expect(spotIndex(s, catalog, 'all').value).toBe(25.5);
  });
  it('measures the change over the types that have both prices, in points', () => {
    // r7g.large has no price 24 hours ago: it counts for the value and not for the change
    const s = snap([['m7g.large', azp(0.22, 0.2)], ['m7g.xlarge', azp(0.33, 0.3)], ['r7g.large', azp(0.9)]]);
    // now: the middle of 22 and 33; then: the middle of 20 and 30
    expect(spotIndex(s, catalog, 'all')).toEqual({ value: 33, change: 2.5, count: 3 });
  });
  it('has a value and no change for a snapshot without earlier prices', () => {
    const s = snap([['m7g.large', azp(0.2)], ['m7g.xlarge', azp(0.3)], ['c6g.large', azp(0.6)]]);
    expect(spotIndex(s, catalog, 'all')).toEqual({ value: 30, change: null, count: 3 });
  });
  it('is empty, never zero, without a type that has both an On-Demand and a Spot price', () => {
    expect(spotIndex(snap([]), catalog, 'all')).toEqual({ value: null, change: null, count: 0 });
    expect(spotIndex(snap([['m7g.large', azp(0.2, 0.2), null], ['c6g.large', azp(null, 0.5)]]), catalog, 'all')).toEqual({ value: null, change: null, count: 0 });
    expect(spotIndex(snap([['m7g.large', azp(0.2, 0.2), 0]]), catalog, 'all').value).toBeNull();
  });
  it('counts only GPU types for the GPU index', () => {
    const s = snap([['m7g.large', azp(0.2, 0.2)], ['g6e.4xlarge', azp(0.5, 0.4)], ['p5.48xlarge', azp(0.7, 0.7)]]);
    expect(spotIndex(s, catalog, 'gpu')).toEqual({ value: 60, change: 5, count: 2 });
  });
});

describe('breadth', () => {
  it('counts the types that rose, stayed and fell, and the share that rose among those with a change', () => {
    expect(breadth(withChanges([1.2, 0, -0.5, null, null]))).toEqual({ up: 1, flat: 1, down: 1, none: 2, upShare: 33 });
  });
  it('has no share when no type has a change', () => {
    expect(breadth(withChanges([null, null]))).toEqual({ up: 0, flat: 0, down: 0, none: 2, upShare: null });
    expect(breadth([])).toEqual({ up: 0, flat: 0, down: 0, none: 0, upShare: null });
  });
});

describe('movers', () => {
  const quotes = withChanges([1.2, 3.4, 0, -0.5, null, 3.4, -2]);
  const names = (list: TypeQuote[]) => list.map((q) => q.spec.type);

  it('lists the largest rises first, equal ones by name', () => {
    expect(names(movers(quotes, 'up', 2))).toEqual(['m7g.t1', 'm7g.t5']);
    expect(names(movers(quotes, 'up', 10))).toEqual(['m7g.t1', 'm7g.t5', 'm7g.t0']);
  });
  it('lists the largest falls first, and neither list holds an unchanged or unknown price', () => {
    expect(names(movers(quotes, 'down', 10))).toEqual(['m7g.t6', 'm7g.t3']);
    expect(movers(withChanges([0, null]), 'up', 5)).toEqual([]);
    expect(movers(withChanges([0, null]), 'down', 5)).toEqual([]);
  });
});

describe('groupChanges', () => {
  const quote = (type: string, change: number | null): TypeQuote => ({ spec: catalog.specs[type]!, summary: {} as TypeQuote['summary'], change });

  it('averages the change of each instance class, largest average first', () => {
    const quotes = [quote('m7g.large', 1), quote('m7g.xlarge', 2.005), quote('c6g.large', -1), quote('r7g.large', null)];
    expect(groupChanges(quotes, 'general')).toEqual([
      { key: 'general', count: 2, avg: 1.5, types: ['m7g.large', 'm7g.xlarge'] },
      { key: 'compute', count: 1, avg: -1, types: ['c6g.large'] },
    ]);
  });
  it('groups GPU types by the GPU model', () => {
    const quotes = [quote('g6e.4xlarge', -2), quote('g5.12xlarge', 4), quote('p5.48xlarge', 0)];
    expect(groupChanges(quotes, 'gpu')).toEqual([
      { key: 'A10G', count: 1, avg: 4, types: ['g5.12xlarge'] },
      { key: 'H100', count: 1, avg: 0, types: ['p5.48xlarge'] },
      { key: 'L40S', count: 1, avg: -2, types: ['g6e.4xlarge'] },
    ]);
  });
  it('names every type of a group by name, the ones without a change too, and counts only the ones with a change', () => {
    const quotes = [quote('m7g.xlarge', 2), quote('m7g.large', null)];
    expect(groupChanges(quotes, 'general')).toEqual([{ key: 'general', count: 1, avg: 2, types: ['m7g.large', 'm7g.xlarge'] }]);
  });
  it('leaves out a group without a change and gives an average of nothing no sign', () => {
    expect(groupChanges([quote('r7g.large', null)], 'general')).toEqual([]);
    const flat = groupChanges([quote('m7g.large', 0.004), quote('m7g.xlarge', -0.005)], 'general');
    expect(Object.is(flat[0]?.avg, 0)).toBe(true);
  });
});

describe('gpuTypeNames', () => {
  it('names a family that has several of the types, and the type itself when it is the only one of its family', () => {
    expect(gpuTypeNames(['g6e.xlarge', 'g6e.4xlarge'])).toBe('g6e');
    expect(gpuTypeNames(['p5.48xlarge'])).toBe('p5.48xlarge');
    expect(gpuTypeNames(['g6e.4xlarge', 'g6.xlarge', 'g6e.xlarge', 'gr6.4xlarge'])).toBe('g6.xlarge, g6e, gr6.4xlarge');
  });
  it('is empty for no type', () => {
    expect(gpuTypeNames([])).toBe('');
  });
});
