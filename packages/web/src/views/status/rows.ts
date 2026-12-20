import { isGpuType, regionByShort, sizeRank, summarize, type InstanceCatalog, type InstanceSpec, type RegionSnapshot, type RegionSummary } from '@spot-monitor/shared';
import type { Filters, Range, RegionColumn } from './filters.js';
import type { ChangePeriod } from './market.js';

export interface Row {
  spec: InstanceSpec;
  /**
   * One entry per selected region whose snapshot has arrived:
   * the summary of the type there, or null when that region does not offer it.
   */
  byRegion: Record<string, RegionSummary | null>;
}

// A snapshot is replaced as a whole on every refresh, so its summaries can be kept as long as the object lives.
const summaries = new WeakMap<RegionSnapshot, Map<string, RegionSummary>>();

/** type -> summary of every type of a snapshot. Computed once per snapshot object. */
export function summariesOf(snapshot: RegionSnapshot): Map<string, RegionSummary> {
  let map = summaries.get(snapshot);
  if (!map) {
    map = new Map(snapshot.types.map((t) => [t.type, summarize(t, snapshot.scoreConfigs)]));
    summaries.set(snapshot, map);
  }
  return map;
}

/** Whether a type of the kind on screen has a collected score in one of the regions on screen. */
export function hasScores(catalog: InstanceCatalog, snapshots: Record<string, RegionSnapshot>, regions: string[], mode: 'general' | 'gpu'): boolean {
  for (const code of regions) {
    const snapshot = snapshots[code];
    if (!snapshot) continue;
    for (const [type, summary] of summariesOf(snapshot)) {
      const spec = catalog.specs[type];
      if (spec && isGpuType(spec) === (mode === 'gpu') && summary.score != null && Number.isFinite(summary.score)) return true;
    }
  }
  return false;
}

const inRange = (value: number, [min, max]: Range): boolean => (min == null || value >= min) && (max == null || value <= max);

export interface RowScope {
  /** codes of the regions on screen */
  regions: string[];
  /** the types of the watchlist, read while its switch is on */
  watched: ReadonlySet<string>;
}

/** The rows of the status table: catalog types that pass the filters and that a region on screen offers. */
export function buildRows(catalog: InstanceCatalog, snapshots: Record<string, RegionSnapshot>, f: Filters, scope: RowScope): Row[] {
  const regions = scope.regions.flatMap((code) => {
    const snapshot = snapshots[code];
    return snapshot ? [{ code, summaries: summariesOf(snapshot) }] : [];
  });
  const bare = f.q.replace('.', '');
  const rows: Row[] = [];
  for (const spec of Object.values(catalog.specs)) {
    if (isGpuType(spec) !== (f.mode === 'gpu')) continue;
    if (f.watch && !scope.watched.has(spec.type)) continue;
    if (f.family && !spec.family.startsWith(f.family)) continue;
    if (!inRange(spec.vcpu, f.vcpu) || !inRange(spec.memMiB / 1024, f.memGiB)) continue;
    if (f.q && !spec.type.includes(f.q) && !spec.type.replace('.', '').startsWith(bare)) continue;

    const byRegion: Row['byRegion'] = {};
    let offered = false;
    let bestScore: number | null = null;
    for (const region of regions) {
      const summary = region.summaries.get(spec.type) ?? null;
      byRegion[region.code] = summary;
      if (summary) {
        offered = true;
        if (summary.score != null && (bestScore == null || summary.score > bestScore)) bestScore = summary.score;
      }
    }
    if (!offered) continue;
    if (f.minScore != null && (bestScore == null || bestScore < f.minScore)) continue;
    rows.push({ spec, byRegion });
  }
  return rows;
}

const byName = new Intl.Collator('en', { numeric: true });

/** Family, then size, then name: m7g.large, m7g.2xlarge, m7g.12xlarge, m7gd.large. */
function compareType(a: Row, b: Row): number {
  return byName.compare(a.spec.family, b.spec.family) || sizeRank(a.spec.size) - sizeRank(b.spec.size) || byName.compare(a.spec.type, b.spec.type);
}

const REGION_VALUE: Record<RegionColumn, (s: RegionSummary, period: ChangePeriod) => number | null> = {
  spot: (s) => s.minSpot,
  change: (s, period) => (period === '7d' ? s.change7dPct : s.change1dPct),
  savings: (s) => s.savingsPct,
  score: (s) => s.score,
  interruption: (s) => s.interruption,
};

/** The number a column sorts by, or null for the type column and for a column that does not exist. */
function valueOf(sort: string, period: ChangePeriod): ((row: Row) => number | null) | null {
  if (sort === 'vcpu') return (row) => row.spec.vcpu;
  if (sort === 'mem') return (row) => row.spec.memMiB;
  if (sort === 'gpu') return (row) => row.spec.gpu?.memMiBTotal ?? null;
  const [short = '', column = ''] = sort.split('.');
  const region = regionByShort(short);
  const read = Object.hasOwn(REGION_VALUE, column) ? REGION_VALUE[column as RegionColumn] : undefined;
  if (!region || !read) return null;
  return (row) => {
    const summary = row.byRegion[region.code];
    return summary ? read(summary, period) : null;
  };
}

/**
 * A sorted copy of the rows. A row without a value in the sorted column comes last in both
 * directions, and rows with equal values keep the type order. `period` is what a change column reads.
 */
export function sortRows(rows: Row[], sort: string, dir: 'asc' | 'desc', period: ChangePeriod): Row[] {
  const sign = dir === 'desc' ? -1 : 1;
  const read = valueOf(sort, period);
  if (!read) return [...rows].sort((a, b) => sign * compareType(a, b));
  const keyed = rows.map((row) => {
    const value = read(row);
    return { row, value: value != null && Number.isFinite(value) ? value : null };
  });
  keyed.sort((a, b) => {
    if (a.value == null || b.value == null) {
      if (a.value != null) return -1;
      if (b.value != null) return 1;
      return compareType(a.row, b.row);
    }
    return sign * (a.value - b.value) || compareType(a.row, b.row);
  });
  return keyed.map((k) => k.row);
}
