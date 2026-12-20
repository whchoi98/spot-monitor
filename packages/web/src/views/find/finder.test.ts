import { describe, expect, it } from 'vitest';
import type { RegionSnapshot } from '@spot-monitor/shared';
import { L40S, activeConfig, az, catalogOf, snapshotOf, spec, typeStatus } from '../../testing/status.js';
import { DEFAULT_FIND, MAX_SELECTED, applyScore, buildCandidates, candidateOf, findToQuery, hasScores, parseFind, sortCandidates, toggleSelected, type FindFilters } from './finder.js';

const find = (over: Partial<FindFilters> = {}): FindFilters => ({ ...DEFAULT_FIND, ...over });
const parse = (text: string): FindFilters => parseFind(new URLSearchParams(text));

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

describe('the address', () => {
  it('reads nothing as the defaults', () => {
    expect(parse('')).toEqual(DEFAULT_FIND);
    expect(findToQuery(DEFAULT_FIND)).toEqual({
      mode: null, vcpu: null, mem: null, gmem: null, arch: null, regions: null, int: null, score: null, hours: null, cap: null, sort: null, sel: null,
    });
  });
  it('round-trips every value', () => {
    const f = find({
      mode: 'gpu', vcpu: [4, 16], memGiB: [32, null], gpuMemGiB: 24, arch: 'x86_64', regions: ['iad', 'icn'], maxBand: 1, minScore: 6,
      hours: 168, cap: 12, sort: 'stable', sel: ['g6e.xlarge@iad', 'g5.xlarge@icn'],
    });
    const query = new URLSearchParams();
    for (const [name, value] of Object.entries(findToQuery(f))) if (value != null) query.set(name, value);
    expect(parseFind(query)).toEqual(f);
    expect(findToQuery(f)).toMatchObject({ int: '10', regions: 'iad,icn', sel: 'g6e.xlarge@iad,g5.xlarge@icn', hours: '168', cap: '12' });
  });
  it('reads a value it cannot use as the default of its field', () => {
    expect(parse('cap=0&hours=5&regions=zz&int=7&score=11&arch=mips&sort=best&gmem=-1&vcpu=9-2')).toEqual(DEFAULT_FIND);
    expect(parse('cap=10001').cap).toBe(1);
    expect(parse('cap=2.5').cap).toBe(1);
    expect(parse('regions=icn,zz,iad').regions).toEqual(['iad', 'icn']);
  });
  it('reads every region as no choice at all', () => {
    expect(parse('regions=iad,pdx,nrt,icn').regions).toEqual([]);
  });
  it('keeps at most 20 selected candidates, each once, and none it cannot read', () => {
    const many = Array.from({ length: 25 }, (_, i) => `m7g.${i + 1}xlarge@iad`);
    expect(parse(`sel=${many.join(',')}`).sel).toHaveLength(MAX_SELECTED);
    expect(parse('sel=m7g.large@iad,m7g.large@iad,m7g.large@zz,nonsense,m7g.large@icn').sel).toEqual(['m7g.large@iad', 'm7g.large@icn']);
  });
});

describe('candidateOf', () => {
  it('finds a candidate by its key, whatever the conditions on screen are', () => {
    const found = candidateOf('g6e.xlarge@iad', catalog, snapshots);
    expect(found).toMatchObject({ key: 'g6e.xlarge@iad', price: 0.9, perVcpu: 0.225 });
    expect(found?.region.code).toBe('us-east-1');
    expect(found?.summary.score).toBe(7);
  });
  it('is null for a key that is not one, a type the catalog does not have, a region without a snapshot and a type without a price', () => {
    expect(candidateOf('nope', catalog, snapshots)).toBeNull();
    expect(candidateOf('zz9.large@iad', catalog, snapshots)).toBeNull();
    expect(candidateOf('m7g.2xlarge@pdx', catalog, snapshots)).toBeNull();
    expect(candidateOf('m6i.2xlarge@icn', catalog, snapshots)).toBeNull();
    expect(candidateOf('c7i.4xlarge@icn', catalog, snapshots)).toBeNull();
  });
});

describe('toggleSelected', () => {
  it('adds a key at the end and takes it out again', () => {
    expect(toggleSelected([], 'a.b@iad')).toEqual(['a.b@iad']);
    expect(toggleSelected(['a.b@iad'], 'c.d@icn')).toEqual(['a.b@iad', 'c.d@icn']);
    expect(toggleSelected(['a.b@iad', 'c.d@icn'], 'a.b@iad')).toEqual(['c.d@icn']);
  });
  it('adds nothing to a full selection, and still takes a key out of it', () => {
    const full = Array.from({ length: MAX_SELECTED }, (_, i) => `m${i}.large@iad`);
    expect(toggleSelected(full, 'x1.large@iad')).toBe(full);
    expect(toggleSelected(full, 'm3.large@iad')).toHaveLength(MAX_SELECTED - 1);
  });
});
