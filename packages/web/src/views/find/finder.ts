import {
  ARCHS, BAND_LIMITS, DEFAULT_FIND, FIND_SORTS, REGIONS, SURVIVAL_HOURS, pricedCandidate, regionByShort, summariesOf,
  type Arch, type Candidate, type FindFilters, type FindSort, type InstanceCatalog, type RegionInfo, type RegionSnapshot, type SurvivalHours,
} from '@spot-monitor/shared';
import { parseRange, rangeText } from '../status/filters.js';

// The finder starts from what someone needs (size, architecture, how stable, how long) and lists
// every type and region that fits, one line per pair, with the cheapest AZ of that region. What
// it computes lives in the shared package, where the chat reads it too; this file reads and
// writes the address.

export {
  ARCHS, BAND_LIMITS, DEFAULT_FIND, FIND_SORTS, applyScore, buildCandidates, candidateKey, hasScores, sortCandidates,
  type Arch, type Candidate, type FindFilters, type FindSort,
} from '@spot-monitor/shared';

/** Lines the table and the chart show; the count of all candidates stands above them. */
export const MAX_SHOWN = 200;
export const MAX_SELECTED = 20;
export const MAX_CAP = 10_000;
const MAX_GPU_MEM = 99_999;
/** How many 7-day price lines the trend chart draws: the selected candidates, or the first of the list. */
export const MAX_TREND = 8;
export const TOP_TREND = 5;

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
  return spec && snapshot ? pricedCandidate(spec, pair.region, summariesOf(snapshot).get(pair.type)) : null;
}

/** The selection with the key taken out, or added at the end. A full selection takes no more and comes back as it is. */
export function toggleSelected(sel: string[], key: string): string[] {
  if (sel.includes(key)) return sel.filter((k) => k !== key);
  return sel.length >= MAX_SELECTED ? sel : [...sel, key];
}
