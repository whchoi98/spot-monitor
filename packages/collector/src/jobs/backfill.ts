import type { InstanceCatalog, SeriesPoint } from '@spot-monitor/shared';
import { INSTANCE_CATALOG_KEY, pricesLayerKey, priceSeriesPk, readJsonGz, writeJsonGz } from '@spot-monitor/store';
import type { DayItem } from '@spot-monitor/store';
import type { Deps } from '../deps.js';
import type { PricesLayer } from '../layers.js';
import type { JobResult } from '../runJob.js';
import { writeSnapshot } from '../snapshot.js';
import { chunk } from '../util.js';
import { groupByDay } from './prices.js';

/**
 * Loads the price history of one region (90 days by default) and rewrites the prices layer.
 * Day items are overwritten, so a second run gives the same result. Run it only while the
 * prices CronJob is suspended: both write the same day items and the same layer file.
 */
export async function runBackfill(deps: Deps, region: string, opts?: { days?: number; chunkTypes?: number }): Promise<JobResult> {
  const days = opts?.days ?? 90;
  const chunkTypes = opts?.chunkTypes ?? 40;
  const catalog = await readJsonGz<InstanceCatalog>(deps.objects, INSTANCE_CATALOG_KEY);
  const offered = catalog?.regions[region]?.offerings;
  if (!offered) throw new Error(`the catalog has no entry for ${region}; run the catalog job first`);

  const now = deps.now();
  const startTime = new Date((now - days * 86400) * 1000);
  const endTime = new Date(now * 1000);
  const latest: PricesLayer['latest'] = {};
  let count = 0;

  for (const types of chunk(Object.keys(offered).sort(), chunkTypes)) {
    const series = new Map<string, Map<number, number>>();
    for await (const page of deps.ec2.spotPriceHistory(region, { startTime, endTime, instanceTypes: types })) {
      for (const r of page) {
        const key = `${r.type}|${r.az}`;
        let byTime = series.get(key);
        if (!byTime) series.set(key, (byTime = new Map()));
        byTime.set(r.ts, r.price);
      }
    }
    const items: DayItem[] = [];
    for (const [key, byTime] of series) {
      const sep = key.indexOf('|');
      const type = key.slice(0, sep);
      const az = key.slice(sep + 1);
      const points: SeriesPoint[] = [...byTime.entries()].sort((a, b) => a[0] - b[0]);
      const pk = priceSeriesPk(region, type, az);
      for (const [day, dayPoints] of groupByDay(points)) items.push({ pk, day, points: dayPoints });
      (latest[type] ??= {})[az] = points[points.length - 1] as SeriesPoint;
      count += points.length;
    }
    await deps.table.putDays(items);
    deps.log({ job: 'backfill', region, types: types.length, items: items.length });
  }

  const layer: PricesLayer = { region, updatedAt: now, latest };
  await writeJsonGz(deps.objects, pricesLayerKey(region), layer);
  await writeSnapshot(deps, region);
  return { count };
}
