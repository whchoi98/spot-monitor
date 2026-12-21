import { REGION_SCORE_KEY, dayKey, reduceSeries, scoreConfigIdFor } from '@spot-monitor/shared';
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

/** Whether a type the region offers uses the score configuration. */
function hasConfig(catalog: InstanceCatalog, region: string, config: string): boolean {
  for (const type of Object.keys(catalog.regions[region]?.offerings ?? {})) {
    const spec = catalog.specs[type];
    if (spec && scoreConfigIdFor(spec) === config) return true;
  }
  return false;
}

/** What a question is about, whatever its range: one type or one score configuration of a region. */
export function seriesSubject(q: SeriesQuery): string {
  return `${q.kind}|${q.region}|${q.kind === 'price' ? q.type : q.config}`;
}

/**
 * The series a question reads: the offered AZs of a type for prices, the one series of the region
 * for scores. None when the catalog does not have the region, the type or the configuration.
 */
export function seriesIds(catalog: InstanceCatalog, q: SeriesQuery): string[] {
  const regionCatalog = catalog.regions[q.region];
  if (!regionCatalog) return [];
  if (q.kind === 'score') return hasConfig(catalog, q.region, q.config) ? [REGION_SCORE_KEY] : [];
  return (regionCatalog.offerings[q.type] ?? []).filter((azId) => regionCatalog.azs[azId] !== undefined);
}

/**
 * Every stored point of one series, as the table holds them: an AZ for prices; for scores the
 * region, with its code as `az` and REGION_SCORE_KEY as `azId`.
 */
export interface RawSeries {
  az: string;
  azId: string;
  points: SeriesPoint[];
}

/** Reads all 90 days of every series of the subject, so that any range can be cut from one read. */
export async function readSeries(table: TableStore, catalog: InstanceCatalog, q: SeriesQuery, now: number): Promise<RawSeries[]> {
  const azs = catalog.regions[q.region]?.azs ?? {};
  const fromDay = dayKey(now - RETENTION_DAYS * DAY_SEC);
  const toDay = dayKey(now);
  return Promise.all(
    seriesIds(catalog, q).map(async (azId) => {
      const az = q.kind === 'price' ? (azs[azId] as string) : q.region;
      const pk = q.kind === 'price' ? priceSeriesPk(q.region, q.type, az) : scoreSeriesPk(q.region, q.config, azId);
      const days = await table.queryDays(pk, fromDay, toDay);
      return { az, azId, points: days.flatMap((d) => d.points) };
    }),
  );
}

/** Cuts the range of the question out of what was read: one series per AZ in the order of the AZ names, or the one score series of the region. */
export function windowSeries(raw: RawSeries[], q: SeriesQuery, now: number): SeriesResponse {
  const start = now - q.days * DAY_SEC;
  const series: SeriesEntry[] = raw.map(({ az, azId, points }) => {
    const { before, inside } = windowPoints(points, start);
    const reduced = reduceSeries(inside, before ? MAX_POINTS_PER_AZ - 1 : MAX_POINTS_PER_AZ);
    return { az, azId, points: before ? [before, ...reduced] : reduced };
  });
  series.sort((a, b) => (a.az < b.az ? -1 : a.az > b.az ? 1 : 0));

  return q.kind === 'price'
    ? { kind: 'price', region: q.region, type: q.type, days: q.days, series }
    : { kind: 'score', region: q.region, config: q.config, days: q.days, series };
}
