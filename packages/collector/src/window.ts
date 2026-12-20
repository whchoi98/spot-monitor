import { WEEK_SEC } from '@spot-monitor/shared';
import type { SeriesPoint } from '@spot-monitor/shared';
import type { SpotPriceRecord } from './deps.js';
import type { PriceWindow } from './layers.js';

/** How far back the prices layer keeps price changes: what the 24-hour and 7-day changes need. */
export const WINDOW_SEC = WEEK_SEC;

/** The points from the one in effect at `from` (the last at or before it) onwards. */
function trim(points: SeriesPoint[], from: number): SeriesPoint[] {
  let start = 0;
  for (let i = 0; i < points.length && (points[i] as SeriesPoint)[0] <= from; i++) start = i;
  return points.slice(start);
}

/**
 * Adds price records to the window and drops what is older than `from`. A time is stored once per
 * series, so the price in effect that every run returns again adds nothing.
 * Returns a new window; the argument is not changed.
 */
export function mergeWindow(window: PriceWindow, records: SpotPriceRecord[], from: number): PriceWindow {
  const added = new Map<string, Map<string, SeriesPoint[]>>();
  for (const r of records) {
    let azs = added.get(r.type);
    if (!azs) added.set(r.type, (azs = new Map()));
    const list = azs.get(r.az);
    if (list) list.push([r.ts, r.price]);
    else azs.set(r.az, [[r.ts, r.price]]);
  }

  const next: PriceWindow = {};
  const put = (type: string, az: string, points: SeriesPoint[]): void => {
    const kept = trim(points, from);
    if (kept.length > 0) (next[type] ??= {})[az] = kept;
  };
  for (const [type, azs] of Object.entries(window)) {
    for (const [az, points] of Object.entries(azs)) {
      const more = added.get(type)?.get(az);
      if (!more) {
        put(type, az, points);
        continue;
      }
      const byTime = new Map<number, number>();
      for (const [ts, price] of points) byTime.set(ts, price);
      for (const [ts, price] of more) byTime.set(ts, price);
      put(type, az, [...byTime].sort((a, b) => a[0] - b[0]));
      added.get(type)?.delete(az);
    }
  }
  for (const [type, azs] of added) {
    for (const [az, points] of azs) {
      const byTime = new Map<number, number>();
      for (const [ts, price] of points) byTime.set(ts, price);
      put(type, az, [...byTime].sort((a, b) => a[0] - b[0]));
    }
  }
  return next;
}
