import { describe, expect, it } from 'vitest';
import { BAND_LIMITS, DEFAULT_FIND, FIND_SORTS, applyScore, buildCandidates, candidateKey, hasScores, pricedCandidate, sortCandidates, summariesOf, type FindFilters } from './finder.js';
import { REGIONS } from './regions.js';
import { L40S, activeConfig, az, catalogOf, snapshotOf, spec, typeStatus } from './testing/status.js';
import type { RegionSnapshot } from './types.js';

const find = (over: Partial<FindFilters> = {}): FindFilters => ({ ...DEFAULT_FIND, ...over });

const arm = { ...spec('m7g.2xlarge', 8, 32), arch: ['arm64' as const] };
const catalog = catalogOf([
  arm,
  spec('m6i.2xlarge', 8, 32),
  spec('t3.2xlarge', 8, 32),
  spec('c7i.4xlarge', 16, 32),
  spec('g6e.xlarge', 4, 32, L40S),
  spec('g5.xlarge', 4, 16, { name: 'A10G', maker: 'NVIDIA', count: 1, memMiBEach: 24 * 1024, memMiBTotal: 24 * 1024 }),
]);

const east: RegionSnapshot = snapshotOf(
  'us-east-1',
  [
    typeStatus('m7g.2xlarge', [az('us-east-1a', 0.08), az('us-east-1b', 0.06)], { od: 0.3264, interruption: 2 }),
    typeStatus('m6i.2xlarge', [az('us-east-1a', 0.12)], { od: 0.384, interruption: 0 }),
    typeStatus('t3.2xlarge', [az('us-east-1a', 0.1)], { od: 0.3328, interruption: null }),
    typeStatus('c7i.4xlarge', [az('us-east-1a', 0.2)], { od: 0.714, interruption: 1 }),
    typeStatus('g6e.xlarge', [az('us-east-1a', 0.9, 7)], { od: 1.861, interruption: 3, scoreConfigId: 't:g6e.xlarge' }),
    typeStatus('g5.xlarge', [az('us-east-1a', 0.4)], { od: 1.006, interruption: 4 }),
    typeStatus('zz9.large', [az('us-east-1a', 0.01)]),
  ],
  { 't:g6e.xlarge': activeConfig('type', ['g6e.xlarge']) },
);
const seoul: RegionSnapshot = snapshotOf('ap-northeast-2', [
  typeStatus('m7g.2xlarge', [az('ap-northeast-2a', 0.07)], { od: 0.4, interruption: 0 }),
  typeStatus('m6i.2xlarge', [az('ap-northeast-2a', null)], { od: 0.47, interruption: 0 }),
]);
const snapshots = { 'us-east-1': east, 'ap-northeast-2': seoul };
const keys = (f: FindFilters): string[] => sortCandidates(buildCandidates(catalog, snapshots, f), f.sort).map((c) => c.key);

describe('buildCandidates', () => {
  it('makes one candidate per type and region that has a price, with the cheapest AZ', () => {
    const list = buildCandidates(catalog, snapshots, find());
    expect(list.map((c) => c.key).sort()).toEqual(['c7i.4xlarge@iad', 'm6i.2xlarge@iad', 'm7g.2xlarge@iad', 'm7g.2xlarge@icn', 't3.2xlarge@iad']);
    const cheapest = list.find((c) => c.key === 'm7g.2xlarge@iad');
    expect(cheapest).toMatchObject({ price: 0.06, perVcpu: 0.0075 });
    expect(cheapest?.summary.minAz).toBe('us-east-1b');
    expect(cheapest?.region.code).toBe('us-east-1');
  });
  it('keeps the kind of instance apart', () => {
    expect(keys(find({ mode: 'gpu' }))).toEqual(['g5.xlarge@iad', 'g6e.xlarge@iad']);
  });
  it('filters by size, architecture, region and GPU memory', () => {
    expect(keys(find({ vcpu: [16, null] }))).toEqual(['c7i.4xlarge@iad']);
    expect(keys(find({ memGiB: [null, 16] }))).toEqual([]);
    expect(keys(find({ arch: 'arm64' }))).toEqual(['m7g.2xlarge@iad', 'm7g.2xlarge@icn']);
    expect(keys(find({ arch: 'x86_64', regions: ['icn'] }))).toEqual([]);
    expect(keys(find({ regions: ['icn'] }))).toEqual(['m7g.2xlarge@icn']);
    expect(keys(find({ mode: 'gpu', gpuMemGiB: 40 }))).toEqual(['g6e.xlarge@iad']);
  });
  it('drops a type without an interruption value once a band is asked for', () => {
    expect(keys(find({ maxBand: 0 }))).toEqual(['m7g.2xlarge@icn', 'm6i.2xlarge@iad']);
    expect(keys(find({ maxBand: 1 }))).toEqual(['m7g.2xlarge@icn', 'm6i.2xlarge@iad', 'c7i.4xlarge@iad']);
    expect(keys(find({ maxBand: 3 }))).not.toContain('t3.2xlarge@iad');
  });
  it('waits for a region whose snapshot has not arrived', () => {
    expect(buildCandidates(catalog, { 'ap-northeast-2': seoul }, find()).map((c) => c.key)).toEqual(['m7g.2xlarge@icn']);
  });
});

describe('placement score', () => {
  it('tells whether any candidate has one', () => {
    expect(hasScores(buildCandidates(catalog, snapshots, find()))).toBe(false);
    expect(hasScores(buildCandidates(catalog, snapshots, find({ mode: 'gpu' })))).toBe(true);
  });
  it('keeps the candidates that reach the minimum and drops those without a score', () => {
    const gpu = buildCandidates(catalog, snapshots, find({ mode: 'gpu' }));
    expect(applyScore(gpu, 7).map((c) => c.key)).toEqual(['g6e.xlarge@iad']);
    expect(applyScore(gpu, 8)).toEqual([]);
    expect(applyScore(gpu, null)).toHaveLength(2);
  });
});

describe('sortCandidates', () => {
  it('sorts by price, the cheapest first', () => {
    expect(keys(find())).toEqual(['m7g.2xlarge@iad', 'm7g.2xlarge@icn', 't3.2xlarge@iad', 'm6i.2xlarge@iad', 'c7i.4xlarge@iad']);
  });
  it('sorts by price per vCPU', () => {
    expect(keys(find({ sort: 'vcpuPrice' }))).toEqual(['m7g.2xlarge@iad', 'm7g.2xlarge@icn', 't3.2xlarge@iad', 'c7i.4xlarge@iad', 'm6i.2xlarge@iad']);
  });
  it('sorts by stability: the lowest band first, then the price, and a missing value last', () => {
    expect(keys(find({ sort: 'stable' }))).toEqual(['m7g.2xlarge@icn', 'm6i.2xlarge@iad', 'c7i.4xlarge@iad', 'm7g.2xlarge@iad', 't3.2xlarge@iad']);
  });
  it('sorts by score and by discount with the best first and a missing value last', () => {
    expect(keys(find({ mode: 'gpu', sort: 'score' }))).toEqual(['g6e.xlarge@iad', 'g5.xlarge@iad']);
    expect(keys(find({ sort: 'savings' }))[0]).toBe('m7g.2xlarge@icn');
  });
  it('sorts by type: family, size, then region', () => {
    expect(keys(find({ sort: 'type' }))).toEqual(['c7i.4xlarge@iad', 'm6i.2xlarge@iad', 'm7g.2xlarge@iad', 'm7g.2xlarge@icn', 't3.2xlarge@iad']);
  });
});

describe('summariesOf', () => {
  it('summarizes every type of a snapshot once per snapshot object', () => {
    const first = summariesOf(east);
    expect(first.get('m7g.2xlarge')).toMatchObject({ minSpot: 0.06, minAz: 'us-east-1b' });
    expect(first.get('g6e.xlarge')?.score).toBe(7);
    expect(summariesOf(east)).toBe(first);
    expect(summariesOf({ ...east })).not.toBe(first);
  });
});

describe('pricedCandidate', () => {
  const region = REGIONS[0];
  if (!region) throw new Error('no region');
  it('is a candidate with its key, price and price per vCPU', () => {
    expect(pricedCandidate(arm, region, summariesOf(east).get('m7g.2xlarge'))).toMatchObject({ key: `m7g.2xlarge@${region.short}`, price: 0.06, perVcpu: 0.0075 });
  });
  it('is null without a summary or without a price', () => {
    expect(pricedCandidate(arm, region, undefined)).toBeNull();
    expect(pricedCandidate(spec('m6i.2xlarge', 8, 32), region, summariesOf(seoul).get('m6i.2xlarge'))).toBeNull();
  });
});

describe('the values the address and the chat share', () => {
  it('names a candidate type@short', () => {
    expect(candidateKey('g6e.xlarge', 'icn')).toBe('g6e.xlarge@icn');
  });
  it('has the defaults, the sort orders and the interruption limits of the finder', () => {
    expect(DEFAULT_FIND).toEqual({
      mode: 'general', vcpu: [null, null], memGiB: [null, null], gpuMemGiB: null, arch: 'any', regions: [], maxBand: null, minScore: null,
      hours: 24, cap: 1, sort: 'price', sel: [],
    });
    expect(FIND_SORTS).toEqual(['price', 'vcpuPrice', 'stable', 'score', 'savings', 'type']);
    expect(BAND_LIMITS).toEqual([5, 10, 15, 20]);
  });
});
