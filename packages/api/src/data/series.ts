import { dayKey, reduceSeries, scoreConfigIdFor } from '@spot-monitor/shared';
import type { InstanceCatalog, SeriesEntry, SeriesPoint, SeriesResponse } from '@spot-monitor/shared';
import { priceSeriesPk, scoreSeriesPk } from '@spot-monitor/store';
import type { TableStore } from '@spot-monitor/store';

export const MAX_POINTS_PER_AZ = 2000;
/** Day items expire after this many days, so a read never needs to go further back. */
export const RETENTION_DAYS = 90;
const DAY_SEC = 86400;

export type SeriesQuery =
  | { kind: 'price'; region: string; type: string; days: number }
  | { kind: 'score'; region: string; config: string; days: number };

/**
 * Orders the points, drops one stored twice, and splits them at the start of the window. A series
 * holds a point only when the value changed, so the value at the start of the window is the last
 * point before it.
 */
export function windowPoints(points: SeriesPoint[], start: number): { before: SeriesPoint | null; inside: SeriesPoint[] } {
  const sorted = [...points].sort((a, b) => a[0] - b[0]);
  let before: SeriesPoint | null = null;
  const inside: SeriesPoint[] = [];
  let lastTime = Number.NEGATIVE_INFINITY;
  for (const p of sorted) {
    if (p[0] === lastTime) continue;
    lastTime = p[0];
    if (p[0] < start) before = p;
    else inside.push(p);
  }
  return { before, inside };
}

/** The AZs of a score configuration: those that offer a type the configuration stands for. */
function configAzIds(catalog: InstanceCatalog, region: string, config: string): string[] {
  const offered = catalog.regions[region]?.offerings ?? {};
  const azIds = new Set<string>();
  for (const [type, ids] of Object.entries(offered)) {
    const spec = catalog.specs[type];
    if (spec && scoreConfigIdFor(spec) === config) for (const id of ids) azIds.add(id);
  }
  return [...azIds];
}

/** Reads one series per AZ. A type or configuration the catalog does not have gives an empty list. */
export async function loadSeries(table: TableStore, catalog: InstanceCatalog, q: SeriesQuery, now: number): Promise<SeriesResponse> {
  const regionCatalog = catalog.regions[q.region];
  const azIds = !regionCatalog ? [] : q.kind === 'price' ? (regionCatalog.offerings[q.type] ?? []) : configAzIds(catalog, q.region, q.config);
  const fromDay = dayKey(now - RETENTION_DAYS * DAY_SEC);
  const toDay = dayKey(now);
  const start = now - q.days * DAY_SEC;

  const series: SeriesEntry[] = [];
  await Promise.all(
    azIds.map(async (azId) => {
      const az = regionCatalog?.azs[azId];
      if (az === undefined) return;
      const pk = q.kind === 'price' ? priceSeriesPk(q.region, q.type, az) : scoreSeriesPk(q.region, q.config, azId);
      const days = await table.queryDays(pk, fromDay, toDay);
      const { before, inside } = windowPoints(days.flatMap((d) => d.points), start);
      const reduced = reduceSeries(inside, before ? MAX_POINTS_PER_AZ - 1 : MAX_POINTS_PER_AZ);
      series.push({ az, azId, points: before ? [before, ...reduced] : reduced });
    }),
  );
  series.sort((a, b) => (a.az < b.az ? -1 : a.az > b.az ? 1 : 0));

  return q.kind === 'price'
    ? { kind: 'price', region: q.region, type: q.type, days: q.days, series }
    : { kind: 'score', region: q.region, config: q.config, days: q.days, series };
}
