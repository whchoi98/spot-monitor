import { useMemo } from 'react';
import { REGIONS, type RegionSnapshot } from '@spot-monitor/shared';
import { useResource, type Resource } from '../../app/useResource.js';
import { SNAPSHOT_REFRESH_MS, snapshotPath } from './regionState.js';

/** The snapshot of each region on screen, asked for again every minute. A region that is not shown is not asked for. */
export function useSnapshots(codes: string[]): Record<string, Resource<RegionSnapshot>> {
  // the list of regions never changes, so these hooks run in the same order on every render
  const all = REGIONS.map((region) =>
    useResource<RegionSnapshot>(codes.includes(region.code) ? snapshotPath(region.code) : null, { refreshMs: SNAPSHOT_REFRESH_MS }),
  );
  return useMemo(
    () => Object.fromEntries(REGIONS.flatMap((region, i) => (codes.includes(region.code) ? [[region.code, all[i]] as const] : []))),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one entry per region, always the same number
    [codes, ...all],
  ) as Record<string, Resource<RegionSnapshot>>;
}
