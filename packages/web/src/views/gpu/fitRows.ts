import { fitGpu, isGpuType, sizeRank, summariesOf, type Fit, type InstanceCatalog, type InstanceSpec, type Need, type RegionSnapshot } from '@spot-monitor/shared';
import { ALL_REGIONS } from '../status/filters.js';

// The fit table itself (its rows and their order) lives in the shared package, where the chat reads it too.
export { buildFitRows, sortFitRows, type FitRow } from '@spot-monitor/shared';

const GIB = 2 ** 30;

const fitOf = (spec: InstanceSpec, need: Need): Fit | null => (spec.gpu ? fitGpu(need, spec.gpu) : null);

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

const gpuMem = (spec: InstanceSpec): number | null => (spec.gpu && spec.gpu.memMiBTotal > 0 ? spec.gpu.memMiBTotal : null);

/**
 * The rows of the combination view: one cell per version of the chosen model for every GPU type a
 * region on screen offers, the smallest GPU memory first. It reads no price, so the catalog says
 * what a region offers.
 */
export function matrixRows(catalog: InstanceCatalog, needs: Need[], codes: string[]): Array<{ spec: InstanceSpec; cells: Array<Fit | null> }> {
  const offers = codes.flatMap((code) => {
    const region = Object.hasOwn(catalog.regions, code) ? catalog.regions[code] : undefined;
    return region ? [region.offerings] : [];
  });
  const rows: Array<{ spec: InstanceSpec; cells: Array<Fit | null> }> = [];
  for (const spec of Object.values(catalog.specs)) {
    if (!isGpuType(spec)) continue;
    if (!offers.some((o) => Object.hasOwn(o, spec.type) && (o[spec.type]?.length ?? 0) > 0)) continue;
    rows.push({ spec, cells: needs.map((need) => fitOf(spec, need)) });
  }
  return rows.sort((a, b) => compareValue(gpuMem(a.spec), gpuMem(b.spec), 1) || compareSpec(a.spec, b.spec));
}

/** The need in whole GiB, rounded up: the memory condition the finder is opened with. Null when the need is not a positive size. */
export function cpuMemGiB(need: Need): number | null {
  return Number.isFinite(need.totalBytes) && need.totalBytes > 0 ? Math.ceil(need.totalBytes / GIB) : null;
}

/**
 * How many types without a GPU have at least `cpuMemGiB` of memory and a Spot price in a region on
 * screen. It counts with the rounded-up value, so the number is what the finder lists types for.
 */
export function cpuCandidateCount(catalog: InstanceCatalog, snapshots: Record<string, RegionSnapshot | undefined>, need: Need, codes: string[]): number {
  const memGiB = cpuMemGiB(need);
  if (memGiB == null) return 0;
  const shown = codes.flatMap((code) => {
    const snapshot = snapshots[code];
    return snapshot ? [summariesOf(snapshot)] : [];
  });
  let count = 0;
  for (const spec of Object.values(catalog.specs)) {
    if (isGpuType(spec) || spec.memMiB < memGiB * 1024) continue;
    const priced = shown.some((summaries) => {
      const price = summaries.get(spec.type)?.minSpot;
      return price != null && Number.isFinite(price);
    });
    if (priced) count += 1;
  }
  return count;
}

/** The finder opened on the types that have that memory: in the region on screen, or in every region. Null without a need. */
export function cpuFindHref(need: Need, region: string): string | null {
  const memGiB = cpuMemGiB(need);
  if (memGiB == null) return null;
  const query = new URLSearchParams({ mem: `${memGiB}-` });
  if (region !== ALL_REGIONS) query.set('regions', region);
  return `/find?${query.toString()}`;
}
