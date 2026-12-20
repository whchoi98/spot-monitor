import { REGIONS } from '@spot-monitor/shared';
import { describe, expect, it } from 'vitest';
import { L40S, activeConfig, az, catalogOf, snapshotOf, spec, typeStatus } from '../../testing/status.js';
import { DEFAULT_FILTERS, type Filters } from './filters.js';
import { buildRows, hasScores, sortRows, type Row } from './rows.js';

const [A, B] = REGIONS.map((r) => r.code) as [string, string];
const SHORT_A = REGIONS[0]!.short;

const catalog = catalogOf([
  spec('m7g.large', 2, 8),
  spec('m7g.2xlarge', 8, 32),
  spec('m7g.12xlarge', 48, 192),
  spec('m7gd.large', 2, 8),
  spec('c6g.large', 2, 4),
  spec('g6e.xlarge', 4, 32, L40S),
  spec('g4ad.xlarge', 4, 16), // a GPU family whose GPU the API does not describe
  spec('x9.large', 2, 8), // in the catalog, offered nowhere
]);

const family = { 'f:m7g': activeConfig('family', ['m7g.large', 'm7g.2xlarge', 'm7g.12xlarge']) };
const snapshots = {
  [A]: snapshotOf(
    A,
    [
      typeStatus('m7g.large', [az(`${A}a`, 0.03, 8), az(`${A}b`, 0.028, 6)], { od: 0.08, scoreConfigId: 'f:m7g' }),
      typeStatus('m7g.2xlarge', [az(`${A}a`, 0.12, 8)], { od: 0.33, scoreConfigId: 'f:m7g' }),
      typeStatus('m7g.12xlarge', [az(`${A}a`, null, 8)], { od: 1.96, scoreConfigId: 'f:m7g' }),
      typeStatus('m7gd.large', [az(`${A}a`, 0.04)]),
      typeStatus('c6g.large', [az(`${A}a`, 0.02)], { interruption: 3 }),
      typeStatus('g6e.xlarge', [az(`${A}a`, 0.61, 9)], { scoreConfigId: 't:g6e.xlarge' }),
      typeStatus('g4ad.xlarge', [az(`${A}a`, 0.2)]),
    ],
    { ...family, 't:g6e.xlarge': activeConfig('type', ['g6e.xlarge']) },
  ),
  [B]: snapshotOf(B, [
    typeStatus('m7g.large', [az(`${B}a`, 0.05, 3)], { od: 0.08, scoreConfigId: 'f:m7g' }),
    typeStatus('g6e.xlarge', [az(`${B}a`, 0.7)]),
  ], family),
};

const NONE: ReadonlySet<string> = new Set();
const types = (rows: Row[]) => rows.map((r) => r.spec.type);
const build = (f: Partial<Filters> = {}, regions: string[] = [A, B], watched: ReadonlySet<string> = NONE) =>
  buildRows(catalog, snapshots, { ...DEFAULT_FILTERS, ...f }, { regions, watched });
const sort = (rows: Row[], key: string, dir: 'asc' | 'desc') => sortRows(rows, key, dir, '1d');

describe('buildRows', () => {
  it('keeps the GPU types in GPU mode and the rest in general mode', () => {
    expect(types(build({ mode: 'gpu' })).sort()).toEqual(['g4ad.xlarge', 'g6e.xlarge']);
    expect(types(build({ mode: 'general' })).sort()).toEqual(['c6g.large', 'm7g.12xlarge', 'm7g.2xlarge', 'm7g.large', 'm7gd.large']);
  });
  it('leaves out a type that no selected region offers', () => {
    expect(types(build({}))).not.toContain('x9.large');
    expect(types(build({}, [B])).sort()).toEqual(['m7g.large']);
  });
  it('gives null for a region that does not offer the type and the summary for one that does', () => {
    const row = build({}).find((r) => r.spec.type === 'c6g.large');
    expect(row?.byRegion[B]).toBeNull();
    expect(row?.byRegion[A]).toMatchObject({ minSpot: 0.02, minAz: `${A}a`, interruption: 3 });
    const m7g = build({}).find((r) => r.spec.type === 'm7g.large');
    expect(m7g?.byRegion[A]).toMatchObject({ minSpot: 0.028, minAz: `${A}b`, savingsPct: 65, score: 8, scoreKind: 'family' });
  });
  it('has no entry for a region that is not selected or whose snapshot has not arrived', () => {
    const onlyA = build({}, [A])[0];
    expect(Object.keys(onlyA?.byRegion ?? {})).toEqual([A]);
    const waiting = buildRows(catalog, { [A]: snapshots[A]! }, DEFAULT_FILTERS, { regions: [A, B], watched: NONE }).find((r) => r.spec.type === 'm7g.large');
    expect(waiting && B in waiting.byRegion).toBe(false);
  });
  it('narrows by family prefix', () => {
    expect(types(build({ family: 'm7g' })).sort()).toEqual(['m7g.12xlarge', 'm7g.2xlarge', 'm7g.large', 'm7gd.large']);
    expect(types(build({ family: 'c6' }))).toEqual(['c6g.large']);
  });
  it('narrows by vCPU range, both ends included', () => {
    expect(types(build({ vcpu: [2, 4] })).sort()).toEqual(['c6g.large', 'm7g.large', 'm7gd.large']);
    expect(types(build({ vcpu: [9, null] }))).toEqual(['m7g.12xlarge']);
  });
  it('narrows by memory in GiB', () => {
    expect(types(build({ memGiB: [8, null] })).sort()).toEqual(['m7g.12xlarge', 'm7g.2xlarge', 'm7g.large', 'm7gd.large']);
    expect(types(build({ memGiB: [null, 4] }))).toEqual(['c6g.large']);
  });
  it('narrows by a part of the type name, with or without the dot', () => {
    expect(types(build({ q: 'm7g.l' }))).toEqual(['m7g.large']);
    expect(types(build({ q: 'm7g2x' }))).toEqual(['m7g.2xlarge']);
    expect(types(build({ q: 'large' })).length).toBe(5);
  });
  it('keeps a row when the score of any selected region reaches the minimum, and drops rows without a score', () => {
    expect(types(build({ minScore: 7 })).sort()).toEqual(['m7g.12xlarge', 'm7g.2xlarge', 'm7g.large']);
    expect(types(build({ minScore: 7 }, [B]))).toEqual([]);
    expect(types(build({ minScore: 3 }, [B]))).toEqual(['m7g.large']);
  });
  it('builds nothing before the first snapshot arrives', () => {
    expect(buildRows(catalog, {}, DEFAULT_FILTERS, { regions: [A, B], watched: NONE })).toEqual([]);
  });
  it('keeps only the watched types while the watchlist switch is on', () => {
    const watched = new Set(['m7g.large', 'g6e.xlarge', 'x9.large']);
    expect(types(build({ watch: true }, [A, B], watched))).toEqual(['m7g.large']);
    expect(types(build({ watch: true, mode: 'gpu' }, [A, B], watched))).toEqual(['g6e.xlarge']);
    expect(types(build({ watch: false }, [A, B], watched))).toHaveLength(5);
    expect(types(build({ watch: true }))).toEqual([]);
  });
});

describe('sortRows', () => {
  const rows = build({});
  it('orders by family and then by size for the type column', () => {
    expect(types(sort(rows, 'type', 'asc'))).toEqual(['c6g.large', 'm7g.large', 'm7g.2xlarge', 'm7g.12xlarge', 'm7gd.large']);
    expect(types(sort(rows, 'type', 'desc'))).toEqual(['m7gd.large', 'm7g.12xlarge', 'm7g.2xlarge', 'm7g.large', 'c6g.large']);
  });
  it('puts a missing value last in both directions', () => {
    // m7g.12xlarge has no price in the first region
    expect(types(sort(rows, `${SHORT_A}.spot`, 'asc'))).toEqual(['c6g.large', 'm7g.large', 'm7gd.large', 'm7g.2xlarge', 'm7g.12xlarge']);
    expect(types(sort(rows, `${SHORT_A}.spot`, 'desc'))).toEqual(['m7g.2xlarge', 'm7gd.large', 'm7g.large', 'c6g.large', 'm7g.12xlarge']);
    expect(types(sort(rows, `${SHORT_A}.savings`, 'desc')).at(-1)).toBe('m7g.12xlarge');
    expect(types(sort(rows, `${SHORT_A}.savings`, 'asc')).at(-1)).toBe('m7g.12xlarge');
  });
  it('puts a type that the region does not offer last as well', () => {
    const second = REGIONS[1]!.short;
    expect(types(sort(rows, `${second}.spot`, 'asc'))[0]).toBe('m7g.large');
    expect(types(sort(rows, `${second}.spot`, 'desc'))[0]).toBe('m7g.large');
  });
  it('orders by score and by interruption range, equal values by type', () => {
    expect(types(sort(rows, `${SHORT_A}.score`, 'desc'))).toEqual(['m7g.large', 'm7g.2xlarge', 'm7g.12xlarge', 'c6g.large', 'm7gd.large']);
    expect(types(sort(rows, `${SHORT_A}.interruption`, 'desc'))[0]).toBe('c6g.large');
  });
  it('orders by vCPU, memory and GPU memory', () => {
    expect(types(sort(rows, 'vcpu', 'desc'))[0]).toBe('m7g.12xlarge');
    expect(types(sort(rows, 'mem', 'asc'))[0]).toBe('c6g.large');
    const gpu = build({ mode: 'gpu' });
    expect(types(sort(gpu, 'gpu', 'asc'))).toEqual(['g6e.xlarge', 'g4ad.xlarge']);
    expect(types(sort(gpu, 'gpu', 'desc'))).toEqual(['g6e.xlarge', 'g4ad.xlarge']);
  });
  it('falls back to the type order for a column it does not know and leaves its input alone', () => {
    const before = types(rows);
    expect(types(sort(rows, 'zzz', 'asc'))).toEqual(types(sort(rows, 'type', 'asc')));
    expect(types(rows)).toEqual(before);
  });
});

describe('sortRows by change', () => {
  const moved = (type: string, now: number, day: number | null, week: number | null) => typeStatus(type, [{ ...az(`${A}a`, now), spot1d: day, spot7d: week }]);
  const snapshot = snapshotOf(A, [
    moved('m7g.large', 0.11, 0.1, 0.2), // +10% over a day, -45% over a week
    moved('m7g.2xlarge', 0.09, 0.1, 0.05), // -10%, +80%
    moved('c6g.large', 0.1, 0.1, null), // 0%, unknown
    moved('m7gd.large', 0.1, null, 0.1), // unknown, 0%
  ]);
  const rows = buildRows(catalog, { [A]: snapshot }, DEFAULT_FILTERS, { regions: [A], watched: NONE });
  const key = `${SHORT_A}.change`;

  it('orders by the change over the chosen period', () => {
    expect(types(sortRows(rows, key, 'desc', '1d')).slice(0, 3)).toEqual(['m7g.large', 'c6g.large', 'm7g.2xlarge']);
    expect(types(sortRows(rows, key, 'asc', '1d')).slice(0, 3)).toEqual(['m7g.2xlarge', 'c6g.large', 'm7g.large']);
    expect(types(sortRows(rows, key, 'desc', '7d')).slice(0, 3)).toEqual(['m7g.2xlarge', 'm7gd.large', 'm7g.large']);
  });
  it('puts a type without a change last in both directions: it is not a change of 0', () => {
    expect(types(sortRows(rows, key, 'desc', '1d')).at(-1)).toBe('m7gd.large');
    expect(types(sortRows(rows, key, 'asc', '1d')).at(-1)).toBe('m7gd.large');
    expect(types(sortRows(rows, key, 'desc', '7d')).at(-1)).toBe('c6g.large');
    expect(types(sortRows(rows, key, 'asc', '7d')).at(-1)).toBe('c6g.large');
  });
});

describe('hasScores', () => {
  // a score counts with the configuration it was asked under, as in a collected snapshot
  const scored = { [A]: snapshotOf(A, [typeStatus('m7g.large', [az(`${A}a`, 0.03, 8)], { scoreConfigId: 'f:m7g' }), typeStatus('g6e.xlarge', [az(`${A}a`, 0.6)])], family) };
  const bare = {
    [A]: snapshotOf(A, [typeStatus('m7g.large', [az(`${A}a`, 0.03)])]),
    [B]: snapshotOf(B, [typeStatus('m7g.large', [az(`${B}a`, 0.03, 7)], { scoreConfigId: 'f:m7g' })], family),
  };

  it('is true when a type of the kind on screen has a score in a region on screen', () => {
    expect(hasScores(catalog, scored, [A], 'general')).toBe(true);
  });
  it('is false when only the other kind has scores', () => {
    expect(hasScores(catalog, scored, [A], 'gpu')).toBe(false);
  });
  it('reads only the regions on screen', () => {
    expect(hasScores(catalog, bare, [A], 'general')).toBe(false);
    expect(hasScores(catalog, bare, [A, B], 'general')).toBe(true);
  });
  it('is false for a region that has not answered and for a type the catalog does not know', () => {
    expect(hasScores(catalog, {}, [A], 'general')).toBe(false);
    expect(hasScores(catalog, { [A]: snapshotOf(A, [typeStatus('zz9.large', [az(`${A}a`, 0.03, 9)], { scoreConfigId: 'f:m7g' })], family) }, [A], 'general')).toBe(false);
  });
});
