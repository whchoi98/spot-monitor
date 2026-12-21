import { fitGpu, type Fit, type Need } from './fit.js';
import { summariesOf } from './finder.js';
import { isGpuType, sizeRank } from './instance.js';
import type { RegionSummary } from './status.js';
import type { InstanceCatalog, InstanceSpec, RegionSnapshot } from './types.js';

// The rows of the fit table: which GPU types hold a model, and what they cost. The GPU screen of
// the web app and the model tool of the chat read the same functions.

/** The orders of the fit table. */
export type FitSort = 'fit' | 'price' | 'headroom' | 'gpuMem' | 'type';

export interface FitRow {
  spec: InstanceSpec;
  /** null when the GPU values of the type are not known: no verdict is better than a wrong one */
  fit: Fit | null;
  /** one entry per region on screen: the summary there, or null when the region does not offer the type or its snapshot has not arrived */
  regions: Record<string, RegionSummary | null>;
  /** the lowest Spot price over the regions on screen, and the code of the region that has it */
  minPrice: number | null;
  minRegion: string | null;
}

const fitOf = (spec: InstanceSpec, need: Need): Fit | null => (spec.gpu ? fitGpu(need, spec.gpu) : null);

/** The rows of the fit table: the GPU types a region on screen offers. A region without a snapshot adds no row and leaves its cell empty. */
export function buildFitRows(catalog: InstanceCatalog, snapshots: Record<string, RegionSnapshot | undefined>, need: Need, codes: string[]): FitRow[] {
  const shown = codes.map((code) => {
    const snapshot = snapshots[code];
    return { code, summaries: snapshot ? summariesOf(snapshot) : null };
  });
  const rows: FitRow[] = [];
  for (const spec of Object.values(catalog.specs)) {
    if (!isGpuType(spec)) continue;
    const regions: FitRow['regions'] = {};
    let offered = false;
    let minPrice: number | null = null;
    let minRegion: string | null = null;
    for (const { code, summaries } of shown) {
      const summary = summaries?.get(spec.type) ?? null;
      regions[code] = summary;
      if (!summary) continue;
      offered = true;
      const price = summary.minSpot;
      if (price != null && Number.isFinite(price) && (minPrice == null || price < minPrice)) {
        minPrice = price;
        minRegion = code;
      }
    }
    if (offered) rows.push({ spec, fit: fitOf(spec, need), regions, minPrice, minRegion });
  }
  return rows;
}

const byName = new Intl.Collator('en', { numeric: true });

/** Family, then size, then name: the order of the status table. */
function compareSpec(a: InstanceSpec, b: InstanceSpec): number {
  return byName.compare(a.family, b.family) || sizeRank(a.size) - sizeRank(b.size) || byName.compare(a.type, b.type);
}

/** Compares two values in the given direction; a missing value comes last in both. */
function compareValue(a: number | null, b: number | null, sign: 1 | -1): number {
  if (a == null || b == null) return a != null ? -1 : b != null ? 1 : 0;
  return sign * (a - b);
}

const VERDICT_RANK = { ok: 0, tight: 1, no: 2 } as const;
const rank = (row: FitRow): number => (row.fit ? VERDICT_RANK[row.fit.verdict] : 3);
const gpuMem = (spec: InstanceSpec): number | null => (spec.gpu && spec.gpu.memMiBTotal > 0 ? spec.gpu.memMiBTotal : null);

const COMPARE: Record<FitSort, (a: FitRow, b: FitRow) => number> = {
  fit: (a, b) => rank(a) - rank(b) || compareValue(a.minPrice, b.minPrice, 1),
  price: (a, b) => compareValue(a.minPrice, b.minPrice, 1),
  headroom: (a, b) => compareValue(a.fit?.headroom ?? null, b.fit?.headroom ?? null, -1),
  gpuMem: (a, b) => compareValue(gpuMem(a.spec), gpuMem(b.spec), 1),
  type: () => 0,
};

/**
 * A sorted copy of the rows. 'fit' puts what fits first and the cheapest first within a verdict;
 * 'headroom' the most room first; the others the smallest value first. A row without the value
 * comes last, and equal rows keep the type order.
 */
export function sortFitRows(rows: FitRow[], sort: FitSort): FitRow[] {
  const compare = COMPARE[sort];
  return [...rows].sort((a, b) => compare(a, b) || compareSpec(a.spec, b.spec));
}
