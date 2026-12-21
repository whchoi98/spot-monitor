import type { InstanceCatalog, Need } from '@spot-monitor/shared';

const GIB = 1024 ** 3;
const MAX_MARKS = 4;
/**
 * The least distance of two reference lines, as a share of the largest value on the axis. The
 * chart writes the label of a line 18px above it, in a plot about 150px high: closer lines get
 * the label of one on the line of the other.
 */
const MIN_MARK_GAP = 0.15;

export interface NeedBar {
  id: string;
  label: string;
  /** the estimated memory need in GiB, two decimals */
  gib: number;
}

/**
 * A bar per version of a model, in the order given. A need that is not a positive number has no bar.
 * Versions that share a name carry their id in it: a chart adds the bars of one name together.
 */
export function needBars(versions: ReadonlyArray<{ id: string; label: string; need: Need }>): NeedBar[] {
  const named = new Map<string, number>();
  for (const { label } of versions) named.set(label, (named.get(label) ?? 0) + 1);
  return versions.flatMap(({ id, label, need }) => {
    const gib = Math.round((need.totalBytes / GIB) * 100) / 100;
    if (!Number.isFinite(gib) || gib <= 0) return [];
    return [{ id, label: (named.get(label) ?? 0) > 1 ? `${label} (${id})` : label, gib }];
  });
}

/**
 * The memory of one GPU (GiB, one decimal) of the GPU types the regions offer, as reference
 * lines for the bars: the values from half of the smallest bar to one and a half of the largest,
 * at most four, those that the most types have, in rising order. Of two values too close for a
 * label each, the one more types have stays, or the smaller when they have as many.
 */
export function gpuMemoryMarks(catalog: InstanceCatalog, codes: string[], bars: ReadonlyArray<{ gib: number }>): number[] {
  if (bars.length === 0) return [];
  const lowest = Math.min(...bars.map((bar) => bar.gib)) / 2;
  const highest = Math.max(...bars.map((bar) => bar.gib)) * 1.5;
  const offered = new Set<string>();
  for (const code of codes) {
    for (const [type, azs] of Object.entries(catalog.regions[code]?.offerings ?? {})) {
      if (azs.length > 0) offered.add(type);
    }
  }
  const counts = new Map<number, number>();
  for (const type of offered) {
    const each = catalog.specs[type]?.gpu?.memMiBEach;
    if (each == null || !(each > 0)) continue;
    const gib = Math.round((each / 1024) * 10) / 10;
    if (gib < lowest || gib > highest) continue;
    counts.set(gib, (counts.get(gib) ?? 0) + 1);
  }
  const gap = Math.max(highest / 1.5, ...counts.keys()) * MIN_MARK_GAP;
  const marks: number[] = [];
  for (const [gib] of [...counts].sort((a, b) => b[1] - a[1] || a[0] - b[0])) {
    if (marks.length === MAX_MARKS) break;
    if (marks.every((mark) => Math.abs(mark - gib) >= gap)) marks.push(gib);
  }
  return marks.sort((a, b) => a - b);
}
