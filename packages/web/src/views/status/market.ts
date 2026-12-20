import { isGpuType, sizeRank, typeClass, type InstanceCatalog, type InstanceSpec, type RegionSnapshot, type RegionSummary } from '@spot-monitor/shared';
import { summariesOf } from './rows.js';

// The figures of the market panels and of the region strip. All of them come from the snapshot of
// one region: the lowest Spot price of each type now, 24 hours ago and 7 days ago.

/** What a change is measured against: the price 24 hours or 7 days before the prices were collected. */
export type ChangePeriod = '1d' | '7d';

export function changeOf(summary: RegionSummary, period: ChangePeriod): number | null {
  return period === '7d' ? summary.change7dPct : summary.change1dPct;
}

/** One type in one region, as a market panel reads it. */
export interface TypeQuote {
  spec: InstanceSpec;
  summary: RegionSummary;
  /** percent, for the chosen period; null when a price is missing */
  change: number | null;
}

/** The types of one kind that a region offers and the catalog knows, in the order of the snapshot (by name). */
export function quotesOf(snapshot: RegionSnapshot, catalog: InstanceCatalog, mode: 'general' | 'gpu', period: ChangePeriod): TypeQuote[] {
  const summaries = summariesOf(snapshot);
  const quotes: TypeQuote[] = [];
  for (const t of snapshot.types) {
    const spec = catalog.specs[t.type];
    const summary = summaries.get(t.type);
    if (!spec || !summary || isGpuType(spec) !== (mode === 'gpu')) continue;
    quotes.push({ spec, summary, change: changeOf(summary, period) });
  }
  return quotes;
}

const round1 = (n: number): number => Math.round(n * 10) / 10 + 0;
const round2 = (n: number): number => Math.round(n * 100) / 100 + 0;

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? (sorted[mid] as number) : ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2;
}

export interface SpotIndex {
  /** the median of "lowest Spot price as a percentage of On-Demand", one decimal */
  value: number | null;
  /** points since 24 hours ago, over the types that have both prices */
  change: number | null;
  /** how many types the value is the median of */
  count: number;
}

/**
 * The price level of a region as one number. A percentage of On-Demand, because the prices of the
 * types differ by four orders of magnitude; the median, so that a few types do not move it.
 */
export function spotIndex(snapshot: RegionSnapshot, catalog: InstanceCatalog, scope: 'all' | 'gpu'): SpotIndex {
  const summaries = summariesOf(snapshot);
  const now: number[] = [];
  const nowOfBoth: number[] = [];
  const thenOfBoth: number[] = [];
  for (const t of snapshot.types) {
    if (scope === 'gpu') {
      const spec = catalog.specs[t.type];
      if (!spec || !isGpuType(spec)) continue;
    }
    const summary = summaries.get(t.type);
    if (!summary || summary.minSpot == null || t.od == null || !Number.isFinite(t.od) || t.od <= 0) continue;
    const ratio = (summary.minSpot / t.od) * 100;
    now.push(ratio);
    if (summary.minSpot1d != null) {
      nowOfBoth.push(ratio);
      thenOfBoth.push((summary.minSpot1d / t.od) * 100);
    }
  }
  const value = median(now);
  const a = median(nowOfBoth);
  const b = median(thenOfBoth);
  return { value: value === null ? null : round1(value), change: a === null || b === null ? null : round1(a - b), count: now.length };
}

export interface Breadth {
  up: number;
  flat: number;
  down: number;
  /** types without a change: a price is missing */
  none: number;
  /** whole percent of the types with a change that rose; null when no type has a change */
  upShare: number | null;
}

export function breadth(quotes: TypeQuote[]): Breadth {
  let up = 0;
  let flat = 0;
  let down = 0;
  let none = 0;
  for (const q of quotes) {
    if (q.change == null) none++;
    else if (q.change > 0) up++;
    else if (q.change < 0) down++;
    else flat++;
  }
  const known = up + flat + down;
  return { up, flat, down, none, upShare: known === 0 ? null : Math.round((up / known) * 100) };
}

const byName = new Intl.Collator('en', { numeric: true });

/** The `n` largest rises or falls, the largest first and equal ones by name. An unchanged or unknown price is in neither. */
export function movers(quotes: TypeQuote[], dir: 'up' | 'down', n: number): TypeQuote[] {
  const sign = dir === 'up' ? 1 : -1;
  return quotes
    .filter((q) => q.change != null && sign * q.change > 0)
    .sort((a, b) => sign * ((b.change as number) - (a.change as number)) || byName.compare(a.spec.type, b.spec.type))
    .slice(0, n);
}

export interface GroupChange {
  /** an instance class (general types) or a GPU model name (GPU types) */
  key: string;
  /** the types of the group that have a change */
  count: number;
  /** their average change in percent, two decimals */
  avg: number;
  /** every type of the group, with a change or not: by family, then by size */
  types: string[];
}

/** The average change of each group, the largest first. A group without a single change is left out. */
export function groupChanges(quotes: TypeQuote[], mode: 'general' | 'gpu'): GroupChange[] {
  const groups = new Map<string, { sum: number; count: number; specs: InstanceSpec[] }>();
  for (const q of quotes) {
    const key = mode === 'gpu' ? (q.spec.gpu?.name ?? 'other') : typeClass(q.spec.family);
    let group = groups.get(key);
    if (!group) groups.set(key, (group = { sum: 0, count: 0, specs: [] }));
    group.specs.push(q.spec);
    if (q.change == null) continue;
    group.sum += q.change;
    group.count++;
  }
  const bySize = (a: InstanceSpec, b: InstanceSpec): number => byName.compare(a.family, b.family) || sizeRank(a.size) - sizeRank(b.size) || byName.compare(a.type, b.type);
  return [...groups]
    .filter(([, g]) => g.count > 0)
    .map(([key, g]) => ({ key, count: g.count, avg: round2(g.sum / g.count), types: g.specs.sort(bySize).map((spec) => spec.type) }))
    .sort((a, b) => b.avg - a.avg || byName.compare(a.key, b.key));
}

/**
 * The instance types of a GPU model in few words: the name of a family that has several of the
 * types, and the type itself when it is the only one of its family.
 */
export function gpuTypeNames(types: readonly string[]): string {
  const families = new Map<string, string[]>();
  for (const type of types) {
    const family = type.slice(0, Math.max(0, type.indexOf('.'))) || type;
    const list = families.get(family);
    if (list) list.push(type);
    else families.set(family, [type]);
  }
  return [...families]
    .map(([family, list]) => (list.length > 1 ? family : (list[0] as string)))
    .sort(byName.compare)
    .join(', ');
}
