import { REGIONS, type InstanceCatalog, type RegionSnapshot } from '@spot-monitor/shared';
import { summariesOf } from '../rows.js';
import { finite } from '../score.js';

/** The best placement score of a GPU model in a region. */
export interface ScoreCell {
  /** the GPU model name */
  gpu: string;
  /** the short code of the region, in capitals */
  region: string;
  score: number;
  /** the types of the model that hold that score in the region */
  types: string[];
}

const byName = new Intl.Collator('en', { numeric: true });

/**
 * One cell per GPU model and region that has a collected score: the highest score over the types
 * of the model. A pair without a collected score has no cell, so a chart leaves it blank and
 * never shows it as a low score. GPU models come by their best score, then by name; regions in
 * the order asked.
 */
export function scoreGrid(snapshots: Record<string, RegionSnapshot | undefined>, catalog: InstanceCatalog, codes: string[]): ScoreCell[] {
  const models = new Map<string, Map<string, { score: number; types: string[] }>>();
  for (const code of codes) {
    const snapshot = snapshots[code];
    if (!snapshot) continue;
    for (const [type, summary] of summariesOf(snapshot)) {
      const gpu = catalog.specs[type]?.gpu?.name;
      if (!gpu || summary.scoreState !== 'active' || !finite(summary.score)) continue;
      let regions = models.get(gpu);
      if (!regions) models.set(gpu, (regions = new Map()));
      const cell = regions.get(code);
      if (!cell || summary.score > cell.score) regions.set(code, { score: summary.score, types: [type] });
      else if (summary.score === cell.score) cell.types.push(type);
    }
  }
  const best = (regions: Map<string, { score: number }>): number => Math.max(...[...regions.values()].map((cell) => cell.score));
  const label = (code: string): string => (REGIONS.find((info) => info.code === code)?.short ?? code).toUpperCase();
  return [...models]
    .sort((a, b) => best(b[1]) - best(a[1]) || byName.compare(a[0], b[0]))
    .flatMap(([gpu, regions]) =>
      codes.flatMap((code) => {
        const cell = regions.get(code);
        return cell ? [{ gpu, region: label(code), score: cell.score, types: cell.types.sort(byName.compare) }] : [];
      }),
    );
}

/**
 * The GPU models of the types the regions list that have no collected score in any of them, by
 * name: they have no row in the grid, so the screen names them in a sentence.
 */
export function unscoredGpuModels(snapshots: Record<string, RegionSnapshot | undefined>, catalog: InstanceCatalog, codes: string[]): string[] {
  const scored = new Set<string>();
  const listed = new Set<string>();
  for (const code of codes) {
    const snapshot = snapshots[code];
    if (!snapshot) continue;
    for (const [type, summary] of summariesOf(snapshot)) {
      const gpu = catalog.specs[type]?.gpu?.name;
      if (!gpu) continue;
      listed.add(gpu);
      if (summary.scoreState === 'active' && finite(summary.score)) scored.add(gpu);
    }
  }
  return [...listed].filter((gpu) => !scored.has(gpu)).sort(byName.compare);
}
