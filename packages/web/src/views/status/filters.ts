import { REGIONS, regionByShort } from '@spot-monitor/shared';
import type { ChangePeriod } from './market.js';

/** A range with both ends included; null leaves that end open. */
export type Range = [min: number | null, max: number | null];

/** The value of `region` that puts every region side by side. */
export const ALL_REGIONS = 'all';

/** Below this width the screen shows one region at a time. */
export const COMPACT_QUERY = '(max-width: 899px)';

/**
 * What the status screen shows, as kept in the address:
 * mode, region (a short code or 'all'), chg (7d), watch (1), family, vcpu (min-max), mem (GiB, min-max), score, q, sort, dir, open.
 */
export interface Filters {
  mode: 'general' | 'gpu';
  /** short code of the region on screen, or 'all' for the comparison of every region */
  region: string;
  /** what a change is measured against */
  chg: ChangePeriod;
  /** only the types of the watchlist */
  watch: boolean;
  /** family prefix, '' for all */
  family: string;
  vcpu: Range;
  memGiB: Range;
  /** keep types whose score reaches this in a selected region */
  minScore: number | null;
  /** part of a type name, '' for all */
  q: string;
  /** 'type' | 'vcpu' | 'mem' | 'gpu' | '<short>.spot' | '<short>.change' | '<short>.savings' | '<short>.score' | '<short>.interruption' */
  sort: string;
  dir: 'asc' | 'desc';
  /** the type whose detail is open */
  open: string | null;
}

/** The columns of the one region on screen. */
export const REGION_COLUMNS = ['spot', 'change', 'savings', 'score', 'interruption'] as const;
export type RegionColumn = (typeof REGION_COLUMNS)[number];
/** The columns of each region where all of them stand side by side. */
export const COMPARE_COLUMNS = ['spot', 'change', 'score'] as const satisfies readonly RegionColumn[];

const FIRST_REGION = REGIONS[0]?.short ?? '';

export const DEFAULT_FILTERS: Filters = {
  mode: 'general',
  region: FIRST_REGION,
  chg: '1d',
  watch: false,
  family: '',
  vcpu: [null, null],
  memGiB: [null, null],
  minScore: null,
  q: '',
  sort: 'type',
  dir: 'asc',
  open: null,
};

/** Every value `sort` can take. */
export function sortKeys(): string[] {
  return ['type', 'vcpu', 'mem', 'gpu', ...REGIONS.flatMap((r) => REGION_COLUMNS.map((column) => `${r.short}.${column}`))];
}

/** The direction a column starts with when its header is chosen: best first, and for a change the largest rise first. */
export function firstDir(sort: string): 'asc' | 'desc' {
  return sort.endsWith('.savings') || sort.endsWith('.score') || sort.endsWith('.change') ? 'desc' : 'asc';
}

/** The region a screen shows for a value of `region`: a narrow screen has no room for the comparison. */
export function shownRegion(region: string, compact: boolean): string {
  return compact && region === ALL_REGIONS ? DEFAULT_FILTERS.region : region;
}

/** The codes of the regions a value of `region` puts on screen. A value that names no region gives the first one. */
export function regionCodes(region: string): string[] {
  if (region === ALL_REGIONS) return REGIONS.map((r) => r.code);
  const code = regionByShort(region)?.code ?? REGIONS[0]?.code;
  return code ? [code] : [];
}

const NAME_PART = /^[a-z0-9.-]{1,40}$/;
const FAMILY = /^[a-z0-9-]{1,20}$/;
const TYPE = /^[a-z0-9-]+\.[a-z0-9-]+$/;
const RANGE = /^(\d+(?:\.\d+)?)?-(\d+(?:\.\d+)?)?$/;

/** The value of `region` an address gives: a short code or 'all'; anything else is the first region. */
export function parseRegion(text: string | null): string {
  return text === ALL_REGIONS || (text != null && regionByShort(text)) ? text : DEFAULT_FILTERS.region;
}

/** 'min-max' with either end left out; a text that is not one, or whose ends are the wrong way round, is no range at all. */
export function parseRange(text: string | null): Range {
  const match = text == null ? null : RANGE.exec(text);
  if (!match) return [null, null];
  const min = match[1] === undefined ? null : Number(match[1]);
  const max = match[2] === undefined ? null : Number(match[2]);
  if (min != null && max != null && min > max) return [null, null];
  return [min, max];
}

function parseScore(text: string | null): number | null {
  if (text == null || !/^\d{1,2}$/.test(text)) return null;
  const score = Number(text);
  return score >= 1 && score <= 10 ? score : null;
}

function parseText(text: string | null, pattern: RegExp): string {
  const clean = (text ?? '').trim().toLowerCase();
  return pattern.test(clean) ? clean : '';
}

/** Reads the filters from the address. A value that is not valid gives the default of its field. */
export function parseFilters(query: URLSearchParams): Filters {
  const sort = query.get('sort') ?? '';
  const open = query.get('open') ?? '';
  return {
    mode: query.get('mode') === 'gpu' ? 'gpu' : 'general',
    region: parseRegion(query.get('region')),
    chg: query.get('chg') === '7d' ? '7d' : '1d',
    watch: query.get('watch') === '1',
    family: parseText(query.get('family'), FAMILY),
    vcpu: parseRange(query.get('vcpu')),
    memGiB: parseRange(query.get('mem')),
    minScore: parseScore(query.get('score')),
    q: parseText(query.get('q'), NAME_PART),
    sort: sortKeys().includes(sort) ? sort : DEFAULT_FILTERS.sort,
    dir: query.get('dir') === 'desc' ? 'desc' : 'asc',
    open: TYPE.test(open) ? open : null,
  };
}

export const rangeText = ([min, max]: Range): string | null => (min == null && max == null ? null : `${min ?? ''}-${max ?? ''}`);

/** The address values for the filters: a patch for setQuery, with null for every value that equals its default. */
export function filtersToQuery(f: Filters): Record<string, string | null> {
  return {
    mode: f.mode === DEFAULT_FILTERS.mode ? null : f.mode,
    region: f.region === DEFAULT_FILTERS.region ? null : f.region,
    chg: f.chg === DEFAULT_FILTERS.chg ? null : f.chg,
    watch: f.watch ? '1' : null,
    family: f.family || null,
    vcpu: rangeText(f.vcpu),
    mem: rangeText(f.memGiB),
    score: f.minScore == null ? null : String(f.minScore),
    q: f.q || null,
    sort: f.sort === DEFAULT_FILTERS.sort ? null : f.sort,
    dir: f.dir === DEFAULT_FILTERS.dir ? null : f.dir,
    open: f.open,
  };
}

/**
 * The address values that change with the region. A sort by a column of a region moves to the
 * region chosen ("by price" stays "by price"); the comparison keeps it only for a column it shows.
 */
export function regionPatch(filters: Filters, region: string): Record<string, string | null> {
  const [short = '', column = ''] = filters.sort.split('.');
  let sorted: Pick<Filters, 'sort' | 'dir'> = filters;
  if (REGIONS.some((r) => r.short === short)) {
    if (region !== ALL_REGIONS) sorted = { sort: `${region}.${column}`, dir: filters.dir };
    else if (!(COMPARE_COLUMNS as readonly string[]).includes(column)) sorted = DEFAULT_FILTERS;
  }
  const next = filtersToQuery({ ...filters, region, sort: sorted.sort, dir: sorted.dir });
  return { region: next['region'] ?? null, sort: next['sort'] ?? null, dir: next['dir'] ?? null };
}
