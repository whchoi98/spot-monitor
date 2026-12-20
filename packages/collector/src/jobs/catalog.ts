import type { InstanceCatalog, InstanceSpec, RegionCatalog } from '@spot-monitor/shared';
import { INSTANCE_CATALOG_KEY, readJsonGz, writeJsonGz } from '@spot-monitor/store';
import type { Deps } from '../deps.js';
import { runPerRegion } from '../runJob.js';
import type { JobResult } from '../runJob.js';
import { writeSnapshot } from '../snapshot.js';

/**
 * Rebuilds the instance catalog: specs, AZ names, per-AZ offerings and On-Demand prices.
 * A region whose EC2 calls fail keeps its previous catalog. A region whose pricing call fails
 * gets fresh EC2 data with its previous prices; both cases are reported as failed.
 * The snapshot of every region with fresh EC2 data is rebuilt after the catalog is written.
 */
export async function runCatalog(deps: Deps): Promise<JobResult & { failed: string[] }> {
  const prev = await readJsonGz<InstanceCatalog>(deps.objects, INSTANCE_CATALOG_KEY);
  const specs: Record<string, InstanceSpec> = {};
  const regions: Record<string, RegionCatalog> = {};
  /** per region: the number of types collected and the error to report, if any */
  const collected = new Map<string, { count: number; err: unknown }>();

  await Promise.all(
    deps.regions.map(async (region) => {
      try {
        const [types, offerings, zones] = await Promise.all([deps.ec2.instanceTypes(region), deps.ec2.offerings(region), deps.ec2.zones(region)]);
        const azs: Record<string, string> = {};
        for (const z of zones) azs[z.azId] = z.az;
        const spotTypes = new Set(types.map((t) => t.type));
        const byType: Record<string, string[]> = {};
        for (const o of offerings) {
          if (!spotTypes.has(o.type) || azs[o.azId] === undefined) continue;
          (byType[o.type] ??= []).push(o.azId);
        }
        for (const list of Object.values(byType)) list.sort();

        let onDemand: Record<string, number>;
        let pricingError: unknown = null;
        try {
          onDemand = await deps.pricing.onDemandLinux(region);
        } catch (err) {
          onDemand = prev?.regions[region]?.onDemand ?? {};
          pricingError = err;
        }

        regions[region] = { azs, offerings: byType, onDemand };
        for (const t of types) specs[t.type] = t;
        collected.set(region, { count: types.length, err: pricingError });
      } catch (err) {
        collected.set(region, { count: 0, err });
      }
    }),
  );
  const fresh = new Set(Object.keys(regions));

  // A region that produced nothing this run keeps what the previous catalog had.
  for (const region of deps.regions) {
    const kept = prev?.regions[region];
    if (regions[region] || !kept) continue;
    regions[region] = kept;
    for (const type of Object.keys(kept.offerings)) {
      const spec = prev.specs[type];
      if (spec && !specs[type]) specs[type] = spec;
    }
  }

  const written = Object.keys(regions).length > 0;
  if (written) {
    const catalog: InstanceCatalog = { builtAt: deps.now(), specs, regions };
    await writeJsonGz(deps.objects, INSTANCE_CATALOG_KEY, catalog, { 'built-at': String(catalog.builtAt) });
  }

  // The status of a region is recorded after its snapshot, so a snapshot that cannot be written
  // is reported as a failure of that region. A collection error is reported first.
  const { failed } = await runPerRegion(deps, 'catalog', async (region) => {
    const result = collected.get(region) ?? { count: 0, err: new Error(`catalog: ${region} was not collected`) };
    let snapshotError: unknown = null;
    if (fresh.has(region)) {
      try {
        await writeSnapshot(deps, region);
      } catch (err) {
        snapshotError = err;
      }
    }
    if (result.err) throw result.err;
    if (snapshotError) throw snapshotError;
    return { count: result.count };
  });
  return { count: written ? Object.keys(specs).length : 0, failed };
}
