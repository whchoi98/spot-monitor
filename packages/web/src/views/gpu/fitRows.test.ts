import { describe, expect, it } from 'vitest';
import { memoryNeed, type GpuSpec, type InstanceCatalog, type RegionSnapshot } from '@spot-monitor/shared';
import { L40S, az, catalogOf, snapshotOf, spec, typeStatus } from '../../testing/status.js';
import { buildFitRows, cpuCandidateCount, cpuFindHref, cpuMemGiB, matrixRows, sortFitRows } from './fitRows.js';

const GIB = 2 ** 30;
const gpu = (name: string, count: number, eachGiB: number): GpuSpec => ({ name, maker: 'NVIDIA', count, memMiBEach: eachGiB * 1024, memMiBTotal: count * eachGiB * 1024 });
const EAST = 'us-east-1';
const SEOUL = 'ap-northeast-2';

const specs = [
  spec('g6e.xlarge', 4, 32, L40S),
  spec('g6e.2xlarge', 8, 64, L40S),
  spec('g5.xlarge', 4, 16, gpu('A10G', 1, 24)),
  spec('g6.12xlarge', 48, 192, gpu('L4', 4, 24)),
  spec('g4dn.xlarge', 4, 16, gpu('T4', 1, 16)),
  spec('p9.xlarge', 4, 16),
  spec('g7.xlarge', 4, 16, gpu('X1', 1, 48)),
  spec('m7i.4xlarge', 16, 64),
  spec('m7i.large', 2, 8),
  spec('r7i.2xlarge', 8, 64),
  spec('r7i.xlarge', 4, 32),
];
const offered = (types: string[]): Record<string, string[]> => Object.fromEntries(types.map((t) => [t, ['az1']]));
const catalog: InstanceCatalog = {
  ...catalogOf(specs),
  regions: {
    [EAST]: { azs: {}, offerings: offered(['g6e.xlarge', 'g6e.2xlarge', 'g5.xlarge', 'g6.12xlarge', 'g4dn.xlarge', 'p9.xlarge', 'm7i.4xlarge']), onDemand: {} },
    [SEOUL]: { azs: {}, offerings: { ...offered(['g6e.xlarge', 'g5.xlarge', 'm7i.4xlarge']), 'g7.xlarge': [] }, onDemand: {} },
  },
};
const east: RegionSnapshot = snapshotOf(EAST, [
  typeStatus('g6e.xlarge', [az('us-east-1a', 0.9)]),
  typeStatus('g6e.2xlarge', [az('us-east-1a', null)]),
  typeStatus('g5.xlarge', [az('us-east-1a', 0.5), az('us-east-1b', 0.4)]),
  typeStatus('g6.12xlarge', [az('us-east-1a', 2)]),
  typeStatus('g4dn.xlarge', [az('us-east-1a', 0.2)]),
  typeStatus('p9.xlarge', [az('us-east-1a', 5)]),
  typeStatus('m7i.4xlarge', [az('us-east-1a', 0.3)]),
  typeStatus('m7i.large', [az('us-east-1a', 0.03)]),
  typeStatus('r7i.2xlarge', [az('us-east-1a', null)]),
  typeStatus('zz9.large', [az('us-east-1a', 0.01)]),
]);
const seoul: RegionSnapshot = snapshotOf(SEOUL, [
  typeStatus('g6e.xlarge', [az('ap-northeast-2a', 0.7)]),
  typeStatus('g5.xlarge', [az('ap-northeast-2a', null)]),
  typeStatus('m7i.4xlarge', [az('ap-northeast-2a', 0.35)]),
  typeStatus('r7i.xlarge', [az('ap-northeast-2a', 0.1)]),
]);
const snapshots = { [EAST]: east, [SEOUL]: seoul };
const BOTH = [EAST, SEOUL];

// file 20 GiB + 2 GiB + 4 GiB (no model structure) = 26 GiB
const need = memoryNeed({ bytes: 20 * GIB, arch: null, context: 8192, concurrency: 1 });
// file 4 GiB + 0.4 GiB + 0.8 GiB = 5.2 GiB
const small = memoryNeed({ bytes: 4 * GIB, arch: null, context: 8192, concurrency: 1 });
const types = (rows: Array<{ spec: { type: string } }>): string[] => rows.map((r) => r.spec.type);
const row = (type: string, codes = BOTH, from: Record<string, RegionSnapshot | undefined> = snapshots) => {
  const found = buildFitRows(catalog, from, need, codes).find((r) => r.spec.type === type);
  if (!found) throw new Error(`no row for ${type}`);
  return found;
};

describe('buildFitRows', () => {
  it('lists the GPU types a region on screen offers, with a verdict each', () => {
    expect(need.totalBytes).toBe(26 * GIB);
    const rows = buildFitRows(catalog, snapshots, need, BOTH);
    expect(types(rows).sort()).toEqual(['g4dn.xlarge', 'g5.xlarge', 'g6.12xlarge', 'g6e.2xlarge', 'g6e.xlarge', 'p9.xlarge']);
    expect(row('g6e.xlarge').fit).toMatchObject({ verdict: 'ok', gpus: 1 });
    expect(row('g5.xlarge').fit).toMatchObject({ verdict: 'tight', gpus: 1 });
    expect(row('g6.12xlarge').fit).toMatchObject({ verdict: 'ok', gpus: 2 });
    expect(row('g4dn.xlarge').fit).toMatchObject({ verdict: 'no', gpus: null });
    expect(row('g6.12xlarge').fit?.headroom).toBeCloseTo(1 - 26 / 96, 10);
  });
  it('gives no verdict to a GPU type whose GPU values are not known', () => {
    expect(row('p9.xlarge').fit).toBeNull();
    expect(row('p9.xlarge').minPrice).toBe(5);
  });
  it('gives the lowest price over the regions on screen and the region that has it', () => {
    expect(row('g6e.xlarge')).toMatchObject({ minPrice: 0.7, minRegion: SEOUL });
    expect(row('g5.xlarge')).toMatchObject({ minPrice: 0.4, minRegion: EAST });
    expect(row('g6e.2xlarge')).toMatchObject({ minPrice: null, minRegion: null });
    expect(row('g6e.xlarge').regions[EAST]?.minSpot).toBe(0.9);
    expect(row('g6e.xlarge').regions[SEOUL]?.minSpot).toBe(0.7);
  });
  it('leaves the cell of a region that does not offer the type empty', () => {
    expect(row('g6.12xlarge').regions).toEqual({ [EAST]: expect.objectContaining({ minSpot: 2 }), [SEOUL]: null });
  });
  it('keeps the verdict when the snapshot of a region has not arrived', () => {
    const r = row('g6e.xlarge', BOTH, { [EAST]: east });
    expect(r.regions[SEOUL]).toBeNull();
    expect(r.fit?.verdict).toBe('ok');
    expect(r).toMatchObject({ minPrice: 0.9, minRegion: EAST });
  });
  it('lists only what the regions on screen offer', () => {
    expect(types(buildFitRows(catalog, snapshots, need, [SEOUL])).sort()).toEqual(['g5.xlarge', 'g6e.xlarge']);
    expect(Object.keys(row('g5.xlarge', [SEOUL]).regions)).toEqual([SEOUL]);
  });
  it('has no rows before a snapshot arrives', () => {
    expect(buildFitRows(catalog, {}, need, BOTH)).toEqual([]);
    expect(buildFitRows(catalog, snapshots, need, [])).toEqual([]);
  });
});

describe('sortFitRows', () => {
  const rows = buildFitRows(catalog, snapshots, need, BOTH);
  it('puts what fits first, the cheapest first within a verdict', () => {
    expect(types(sortFitRows(rows, 'fit'))).toEqual(['g6e.xlarge', 'g6.12xlarge', 'g6e.2xlarge', 'g5.xlarge', 'g4dn.xlarge', 'p9.xlarge']);
  });
  it('sorts by the lowest price, a type without one last', () => {
    expect(types(sortFitRows(rows, 'price'))).toEqual(['g4dn.xlarge', 'g5.xlarge', 'g6e.xlarge', 'g6.12xlarge', 'p9.xlarge', 'g6e.2xlarge']);
  });
  it('sorts by headroom, the most room first and a type without a verdict last', () => {
    expect(types(sortFitRows(rows, 'headroom'))).toEqual(['g6.12xlarge', 'g6e.xlarge', 'g6e.2xlarge', 'g5.xlarge', 'g4dn.xlarge', 'p9.xlarge']);
  });
  it('sorts by GPU memory, the smallest first and a type without the value last', () => {
    expect(types(sortFitRows(rows, 'gpuMem'))).toEqual(['g4dn.xlarge', 'g5.xlarge', 'g6e.xlarge', 'g6e.2xlarge', 'g6.12xlarge', 'p9.xlarge']);
  });
  it('sorts by family, then size', () => {
    expect(types(sortFitRows(rows, 'type'))).toEqual(['g4dn.xlarge', 'g5.xlarge', 'g6.12xlarge', 'g6e.xlarge', 'g6e.2xlarge', 'p9.xlarge']);
  });
  it('leaves the list it was given as it is', () => {
    const before = types(rows);
    sortFitRows(rows, 'price');
    expect(types(rows)).toEqual(before);
  });
});

describe('matrixRows', () => {
  it('has one cell per version for every GPU type the regions offer, the smallest GPU memory first', () => {
    const rows = matrixRows(catalog, [need, small], BOTH);
    expect(types(rows)).toEqual(['g4dn.xlarge', 'g5.xlarge', 'g6e.xlarge', 'g6e.2xlarge', 'g6.12xlarge', 'p9.xlarge']);
    for (const r of rows) expect(r.cells).toHaveLength(2);
    expect(rows[0]?.cells.map((c) => c?.verdict)).toEqual(['no', 'ok']);
    expect(rows[1]?.cells.map((c) => c?.verdict)).toEqual(['tight', 'ok']);
    expect(rows.at(-1)?.cells).toEqual([null, null]);
  });
  it('lists only what the regions on screen offer', () => {
    expect(types(matrixRows(catalog, [need], [SEOUL]))).toEqual(['g5.xlarge', 'g6e.xlarge']);
    expect(matrixRows(catalog, [need], ['eu-west-9'])).toEqual([]);
    expect(matrixRows(catalog, [], [SEOUL]).map((r) => r.cells)).toEqual([[], []]);
  });
});

describe('CPU inference', () => {
  it('rounds the need up to whole GiB', () => {
    expect(cpuMemGiB(need)).toBe(26);
    expect(cpuMemGiB(small)).toBe(6);
    expect(cpuMemGiB({ ...need, totalBytes: 0 })).toBeNull();
    expect(cpuMemGiB({ ...need, totalBytes: Number.NaN })).toBeNull();
  });
  it('counts the types without a GPU that have the memory and a price', () => {
    // m7i.4xlarge has both; r7i.2xlarge has no price; r7i.xlarge (32 GiB) has a price in Seoul; m7i.large is too small
    expect(cpuCandidateCount(catalog, snapshots, need, BOTH)).toBe(2);
    expect(cpuCandidateCount(catalog, snapshots, need, [EAST])).toBe(1);
    expect(cpuCandidateCount(catalog, snapshots, small, [EAST])).toBe(2);
    expect(cpuCandidateCount(catalog, snapshots, memoryNeed({ bytes: 30 * GIB, arch: null, context: 8192, concurrency: 1 }), BOTH)).toBe(1);
  });
  it('opens the finder on the memory, in the region on screen or in all of them', () => {
    expect(cpuFindHref(need, 'all')).toBe('/find?mem=26-');
    expect(cpuFindHref(need, 'icn')).toBe('/find?mem=26-&regions=icn');
    expect(cpuFindHref(small, 'iad')).toBe('/find?mem=6-&regions=iad');
    expect(cpuFindHref({ ...need, totalBytes: 0 }, 'all')).toBeNull();
  });
  it('counts nothing without a snapshot or a need', () => {
    expect(cpuCandidateCount(catalog, {}, need, BOTH)).toBe(0);
    expect(cpuCandidateCount(catalog, snapshots, { ...need, totalBytes: 0 }, BOTH)).toBe(0);
  });
});
