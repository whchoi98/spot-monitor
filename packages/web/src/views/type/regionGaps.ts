import { REGIONS, type RegionSnapshot } from '@spot-monitor/shared';
import { summariesOf } from '../status/rows.js';
import { finite } from '../status/score.js';

export interface RegionGap {
  /** the short code of the region, in capitals */
  region: string;
  /** the cheapest Spot price over the AZs of the region */
  spot: number;
  od: number;
}

/**
 * The cheapest Spot price of a type beside its On-Demand price, per region in the order of the
 * regions. `left` counts the regions that offer the type and lack one of the two prices. A region
 * that does not offer the type, or whose snapshot is not there, is not counted.
 */
export function regionGaps(type: string, snapshots: Record<string, RegionSnapshot | undefined>): { rows: RegionGap[]; left: number } {
  const rows: RegionGap[] = [];
  let left = 0;
  for (const info of REGIONS) {
    const snapshot = snapshots[info.code];
    const status = snapshot?.types.find((entry) => entry.type === type);
    if (!snapshot || !status) continue;
    const spot = summariesOf(snapshot).get(type)?.minSpot ?? null;
    if (finite(spot) && finite(status.od) && status.od > 0) rows.push({ region: info.short.toUpperCase(), spot, od: status.od });
    else left += 1;
  }
  return { rows, left };
}
