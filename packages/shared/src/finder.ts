import { isGpuType, sizeRank } from './instance.js';
import { REGIONS, type RegionInfo } from './regions.js';
import { summarize, type RegionSummary } from './status.js';
import type { SurvivalHours } from './survival.js';
import type { InstanceCatalog, InstanceSpec, RegionSnapshot } from './types.js';

// The finder starts from what someone needs (size, architecture, how stable, how long) and lists
// every type and region that fits, one line per pair, with the cheapest AZ of that region. The
// condition search of the web app and the search tool of the chat read the same functions, so a
// row the chat names is the row the screen shows.

/** A range with both ends included; null leaves that end open. */
export type Range = [min: number | null, max: number | null];

export const FIND_SORTS = ['price', 'vcpuPrice', 'stable', 'score', 'savings', 'type'] as const;
export type FindSort = (typeof FIND_SORTS)[number];
export const ARCHS = ['x86_64', 'arm64'] as const;
export type Arch = (typeof ARCHS)[number];

// A snapshot is replaced as a whole on every refresh, so its summaries can be kept as long as the object lives.
const summaryCache = new WeakMap<RegionSnapshot, Map<string, RegionSummary>>();

/** type -> summary of every type of a snapshot. Computed once per snapshot object. */
export function summariesOf(snapshot: RegionSnapshot): Map<string, RegionSummary> {
  let map = summaryCache.get(snapshot);
  if (!map) {
    map = new Map(snapshot.types.map((t) => [t.type, summarize(t, snapshot.scoreConfigs)]));
    summaryCache.set(snapshot, map);
  }
  return map;
}

/**
 * What the finder asks for, as kept in the address: mode, vcpu and mem (min-max), gmem, arch,
 * regions (short codes), int (5, 10, 15 or 20), score, hours, cap, sort, sel (type@short).
 */
export interface FindFilters {
  mode: 'general' | 'gpu';
  vcpu: Range;
  memGiB: Range;
  /** least GPU memory of the instance in GiB, all GPUs together; read in GPU mode only */
  gpuMemGiB: number | null;
  arch: 'any' | Arch;
  /** short codes in the order of REGIONS; empty for every region */
  regions: string[];
  /** highest interruption band allowed (index into INTERRUPTION_LABELS, 0 to 3); null for any */
  maxBand: number | null;
  minScore: number | null;
  /** how long the instances should run: what the survival estimate is for */
  hours: SurvivalHours;
  /** instances needed: goes into the score query */
  cap: number;
  sort: FindSort;
  /** selected candidates, as their keys */
  sel: string[];
}

export const DEFAULT_FIND: FindFilters = {
  mode: 'general', vcpu: [null, null], memGiB: [null, null], gpuMemGiB: null, arch: 'any', regions: [], maxBand: null, minScore: null,
  hours: 24, cap: 1, sort: 'price', sel: [],
};

/** The percent an interruption band ends at, as the address writes the band: 5 for '<5%' up to 20 for '15-20%'. */
export const BAND_LIMITS = [5, 10, 15, 20] as const;

export const candidateKey = (type: string, short: string): string => `${type}@${short}`;

/** One type in one region that has a Spot price there. */
export interface Candidate {
  /** type@short: what the address keeps of a selected candidate */
  key: string;
  spec: InstanceSpec;
  region: RegionInfo;
  summary: RegionSummary;
  /** the lowest Spot price of the region, per hour */
  price: number;
  perVcpu: number;
}

/** A type in a region as a candidate; null when it has no Spot price there. The list and a selection read by its key use the same rule. */
export function pricedCandidate(spec: InstanceSpec, region: RegionInfo, summary: RegionSummary | undefined): Candidate | null {
  const price = summary?.minSpot;
  if (!summary || price == null || !Number.isFinite(price) || price <= 0) return null;
  return { key: candidateKey(spec.type, region.short), spec, region, summary, price, perVcpu: price / Math.max(1, spec.vcpu) };
}

const inRange = (value: number, [min, max]: Range): boolean => (min == null || value >= min) && (max == null || value <= max);

/**
 * Every type and region that fits the requirements, in the order of the regions and of each
 * snapshot. A region whose snapshot has not arrived adds nothing yet. The minimum score is not
 * applied here: `applyScore` does that, after the screen has seen whether any candidate has a score.
 */
export function buildCandidates(catalog: InstanceCatalog, snapshots: Record<string, RegionSnapshot | undefined>, f: FindFilters): Candidate[] {
  const list: Candidate[] = [];
  for (const region of REGIONS) {
    if (f.regions.length > 0 && !f.regions.includes(region.short)) continue;
    const snapshot = snapshots[region.code];
    if (!snapshot) continue;
    const summaries = summariesOf(snapshot);
    for (const t of snapshot.types) {
      const spec = Object.hasOwn(catalog.specs, t.type) ? catalog.specs[t.type] : undefined;
      if (!spec || isGpuType(spec) !== (f.mode === 'gpu')) continue;
      if (!inRange(spec.vcpu, f.vcpu) || !inRange(spec.memMiB / 1024, f.memGiB)) continue;
      if (f.arch !== 'any' && !spec.arch.includes(f.arch)) continue;
      if (f.mode === 'gpu' && f.gpuMemGiB != null && (spec.gpu?.memMiBTotal ?? 0) / 1024 < f.gpuMemGiB) continue;
      const candidate = pricedCandidate(spec, region, summaries.get(t.type));
      if (!candidate) continue;
      // a type without an interruption value cannot be said to be within a band
      const band = candidate.summary.interruption;
      if (f.maxBand != null && (band == null || band > f.maxBand)) continue;
      list.push(candidate);
    }
  }
  return list;
}

/** True when a candidate has a collected placement score: without one the score filter and sort have nothing to read. */
export function hasScores(list: Candidate[]): boolean {
  return list.some((c) => c.summary.score != null);
}

/** The candidates whose score reaches the minimum. A candidate without a score does not. */
export function applyScore(list: Candidate[], minScore: number | null): Candidate[] {
  return minScore == null ? list : list.filter((c) => c.summary.score != null && c.summary.score >= minScore);
}

const byName = new Intl.Collator('en', { numeric: true });
const regionOrder = new Map(REGIONS.map((r, i) => [r.code, i]));

function compareType(a: Candidate, b: Candidate): number {
  return (
    byName.compare(a.spec.family, b.spec.family) ||
    sizeRank(a.spec.size) - sizeRank(b.spec.size) ||
    byName.compare(a.spec.type, b.spec.type) ||
    (regionOrder.get(a.region.code) ?? 0) - (regionOrder.get(b.region.code) ?? 0)
  );
}

/** a value to sort by and its direction; a candidate without the value comes last */
const SORT_VALUE: Record<Exclude<FindSort, 'type'>, [read: (c: Candidate) => number | null, sign: 1 | -1]> = {
  price: [(c) => c.price, 1],
  vcpuPrice: [(c) => c.perVcpu, 1],
  stable: [(c) => c.summary.interruption, 1],
  score: [(c) => c.summary.score, -1],
  savings: [(c) => c.summary.savingsPct, -1],
};

/** A sorted copy. Equal values go by price, then by type and region. */
export function sortCandidates(list: Candidate[], sort: FindSort): Candidate[] {
  if (sort === 'type') return [...list].sort(compareType);
  const [read, sign] = SORT_VALUE[sort];
  return [...list].sort((a, b) => {
    const x = read(a);
    const y = read(b);
    if (x == null || y == null) {
      if (x != null) return -1;
      if (y != null) return 1;
    } else if (x !== y) return sign * (x - y);
    return a.price - b.price || compareType(a, b);
  });
}
