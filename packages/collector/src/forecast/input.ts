import { DAY_SEC, dayKey } from '@spot-monitor/shared';
import type { RegionSnapshot, SeriesPoint } from '@spot-monitor/shared';
import type { TableStore } from '@spot-monitor/store';

// What the forecast job reads: which series a region has and their stored points.

/** Day items expire after this many days, so a read never needs to go further back. */
const RETENTION_DAYS = 90;

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export const priceSeriesId = (region: string, type: string, az: string): string => `p|${region}|${type}|${az}`;
export const scoreSeriesId = (region: string, configId: string): string => `s|${region}|${configId}`;

/**
 * The stored points of a series from 90 days before `asOf`, ascending by time; a time stored twice
 * is kept once. A series holds a point only when its value changed.
 */
export async function readPoints(table: TableStore, pk: string, asOf: number): Promise<SeriesPoint[]> {
  const days = await table.queryDays(pk, dayKey(asOf - RETENTION_DAYS * DAY_SEC), dayKey(asOf));
  const sorted = days.flatMap((d) => d.points).sort((a, b) => a[0] - b[0]);
  return sorted.filter((p, i) => i === 0 || p[0] !== (sorted[i - 1] as SeriesPoint)[0]);
}

/** The price series a forecast is made for: the AZs of each type that have a Spot price now, by type and then AZ name. */
export function priceTargets(snapshot: RegionSnapshot): Array<{ type: string; az: string; azId: string; od: number | null }> {
  const out: Array<{ type: string; az: string; azId: string; od: number | null }> = [];
  for (const t of [...snapshot.types].sort((a, b) => byText(a.type, b.type))) {
    for (const az of [...t.azs].sort((a, b) => byText(a.az, b.az))) {
      if (az.spot != null) out.push({ type: t.type, az: az.az, azId: az.azId, od: t.od ?? null });
    }
  }
  return out;
}

/** The score series of a region: one per score configuration, by its id. */
export function scoreTargets(snapshot: RegionSnapshot): Array<{ configId: string; kind: 'type' | 'family' }> {
  return Object.entries(snapshot.scoreConfigs)
    .sort((a, b) => byText(a[0], b[0]))
    .map(([configId, info]) => ({ configId, kind: info.kind }));
}
