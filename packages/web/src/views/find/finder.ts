import {
  REGIONS, SURVIVAL_HOURS, isGpuType, regionByShort, sizeRank,
  type InstanceCatalog, type InstanceSpec, type RegionInfo, type RegionSnapshot, type RegionSummary, type SurvivalHours,
} from '@spot-monitor/shared';
import { parseRange, rangeText, type Range } from '../status/filters.js';
import { summariesOf } from '../status/rows.js';

// The finder starts from what someone needs (size, architecture, how stable, how long) and lists
// every type and region that fits, one line per pair, with the cheapest AZ of that region.

export const FIND_SORTS = ['price', 'vcpuPrice', 'stable', 'score', 'savings', 'type'] as const;
export type FindSort = (typeof FIND_SORTS)[number];
export const ARCHS = ['x86_64', 'arm64'] as const;
export type Arch = (typeof ARCHS)[number];

/** Lines the table and the chart show; the count of all candidates stands above them. */
export const MAX_SHOWN = 200;
export const MAX_SELECTED = 20;
export const MAX_CAP = 10_000;
const MAX_GPU_MEM = 99_999;
/** How many 7-day price lines the trend chart draws: the selected candidates, or the first of the list. */
export const MAX_TREND = 8;
export const TOP_TREND = 5;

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

const KEY = /^([a-z0-9-]+\.[a-z0-9-]+)@([a-z0-9]+)$/;

/** The type and the region of a candidate key; null when the text is not one or names no region. */
export function parseKey(key: string): { type: string; region: RegionInfo } | null {
  const match = KEY.exec(key);
  const region = match?.[2] === undefined ? undefined : regionByShort(match[2]);
  return match?.[1] !== undefined && region ? { type: match[1], region } : null;
}

function wholeNumber(text: string | null, min: number, max: number): number | null {
  if (text == null || !/^\d{1,6}$/.test(text)) return null;
  const n = Number(text);
  return n >= min && n <= max ? n : null;
}

/** What a typed number of the form means in the address: its digits, or '' when it is empty or cannot be used. */
export function typedNumber(name: 'gmem' | 'cap', text: string): string {
  const n = name === 'cap' ? wholeNumber(text.trim(), 1, MAX_CAP) : wholeNumber(text.trim(), 1, MAX_GPU_MEM);
  return n == null ? '' : String(n);
}

function parseRegions(text: string | null): string[] {
  const named = new Set((text ?? '').split(','));
  const shorts = REGIONS.filter((r) => named.has(r.short)).map((r) => r.short);
  // every region is the same as no choice
  return shorts.length === REGIONS.length ? [] : shorts;
}

function parseSel(text: string | null): string[] {
  const keys: string[] = [];
  for (const key of (text ?? '').split(',')) {
    if (keys.length >= MAX_SELECTED) break;
    if (parseKey(key) && !keys.includes(key)) keys.push(key);
  }
  return keys;
}

/** Reads the finder's values from the address. A value that is not valid gives the default of its field. */
export function parseFind(query: URLSearchParams): FindFilters {
  const arch = query.get('arch');
  const sort = query.get('sort');
  const band = BAND_LIMITS.indexOf(Number(query.get('int')) as (typeof BAND_LIMITS)[number]);
  const hours = wholeNumber(query.get('hours'), 1, 720);
  return {
    mode: query.get('mode') === 'gpu' ? 'gpu' : 'general',
    vcpu: parseRange(query.get('vcpu')),
    memGiB: parseRange(query.get('mem')),
    gpuMemGiB: wholeNumber(query.get('gmem'), 1, MAX_GPU_MEM),
    arch: (ARCHS as readonly string[]).includes(arch ?? '') ? (arch as Arch) : 'any',
    regions: parseRegions(query.get('regions')),
    maxBand: band >= 0 && /^\d{1,2}$/.test(query.get('int') ?? '') ? band : null,
    minScore: wholeNumber(query.get('score'), 1, 10),
    hours: (SURVIVAL_HOURS as readonly number[]).includes(hours ?? -1) ? (hours as SurvivalHours) : DEFAULT_FIND.hours,
    cap: wholeNumber(query.get('cap'), 1, MAX_CAP) ?? DEFAULT_FIND.cap,
    sort: (FIND_SORTS as readonly string[]).includes(sort ?? '') ? (sort as FindSort) : DEFAULT_FIND.sort,
    sel: parseSel(query.get('sel')),
  };
}

/** The address values of the finder: a patch for setQuery, with null for every value that equals its default. */
export function findToQuery(f: FindFilters): Record<string, string | null> {
  return {
    mode: f.mode === DEFAULT_FIND.mode ? null : f.mode,
    vcpu: rangeText(f.vcpu),
    mem: rangeText(f.memGiB),
    gmem: f.gpuMemGiB == null ? null : String(f.gpuMemGiB),
    arch: f.arch === 'any' ? null : f.arch,
    regions: f.regions.length === 0 ? null : f.regions.join(','),
    int: f.maxBand == null ? null : String(BAND_LIMITS[f.maxBand] ?? ''),
    score: f.minScore == null ? null : String(f.minScore),
    hours: f.hours === DEFAULT_FIND.hours ? null : String(f.hours),
    cap: f.cap === DEFAULT_FIND.cap ? null : String(f.cap),
    sort: f.sort === DEFAULT_FIND.sort ? null : f.sort,
    sel: f.sel.length === 0 ? null : f.sel.join(','),
  };
}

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

/** A type in a region as a candidate; null when it has no Spot price there. */
function priced(spec: InstanceSpec, region: RegionInfo, summary: RegionSummary | undefined): Candidate | null {
  const price = summary?.minSpot;
  if (!summary || price == null || !Number.isFinite(price) || price <= 0) return null;
  return { key: candidateKey(spec.type, region.short), spec, region, summary, price, perVcpu: price / Math.max(1, spec.vcpu) };
}

/**
 * The candidate a key names, whatever the conditions on screen are: a selection outlives the
 * conditions it was made under. Null when the key is not one, the catalog does not have the type,
 * the snapshot of the region has not arrived or the type has no price there.
 */
export function candidateOf(key: string, catalog: InstanceCatalog, snapshots: Record<string, RegionSnapshot | undefined>): Candidate | null {
  const pair = parseKey(key);
  if (!pair || !Object.hasOwn(catalog.specs, pair.type)) return null;
  const spec = catalog.specs[pair.type];
  const snapshot = snapshots[pair.region.code];
  return spec && snapshot ? priced(spec, pair.region, summariesOf(snapshot).get(pair.type)) : null;
}

/** The selection with the key taken out, or added at the end. A full selection takes no more and comes back as it is. */
export function toggleSelected(sel: string[], key: string): string[] {
  if (sel.includes(key)) return sel.filter((k) => k !== key);
  return sel.length >= MAX_SELECTED ? sel : [...sel, key];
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
      const candidate = priced(spec, region, summaries.get(t.type));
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
