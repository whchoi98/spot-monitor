import { dayKey } from '@spot-monitor/shared';
import type { SeriesPoint } from '@spot-monitor/shared';
import { pricesLayerKey, priceSeriesPk, readJsonGz, writeJsonGz } from '@spot-monitor/store';
import type { Deps, SpotPriceRecord } from '../deps.js';
import type { PricesLayer } from '../layers.js';
import type { JobResult } from '../runJob.js';
import { writeSnapshot } from '../snapshot.js';
import { mapLimit } from '../util.js';
import { mergeWindow, WINDOW_SEC } from '../window.js';

const LOOKBACK_SEC = 3600;
/** EC2 keeps 90 days of Spot price history */
const MAX_LOOKBACK_SEC = 90 * 86400;
const WRITE_CONCURRENCY = 16;

/** Groups points (ascending) by UTC day. */
export function groupByDay(points: SeriesPoint[]): Map<string, SeriesPoint[]> {
  const days = new Map<string, SeriesPoint[]>();
  for (const p of points) {
    const day = dayKey(p[0]);
    const list = days.get(day);
    if (list) list.push(p);
    else days.set(day, [p]);
  }
  return days;
}

/**
 * Compares price records with the latest known price of each series. A record is a new point
 * when it took effect after the latest one. Returns a new map; the argument is not changed.
 * Point lists are keyed `${type}|${az}` and ascending by time.
 */
export function diffPrices(
  latest: PricesLayer['latest'],
  records: SpotPriceRecord[],
): { latest: PricesLayer['latest']; points: Map<string, SeriesPoint[]> } {
  const next: PricesLayer['latest'] = {};
  for (const [type, azs] of Object.entries(latest)) next[type] = { ...azs };
  const points = new Map<string, SeriesPoint[]>();
  for (const r of [...records].sort((a, b) => a.ts - b.ts)) {
    const azs = (next[r.type] ??= {});
    const current = azs[r.az];
    if (current && r.ts <= current[0]) continue;
    const point: SeriesPoint = [r.ts, r.price];
    azs[r.az] = point;
    const key = `${r.type}|${r.az}`;
    const list = points.get(key);
    if (list) list.push(point);
    else points.set(key, [point]);
  }
  return { latest: next, points };
}

/**
 * Collects the current Spot prices of one region. The request covers the last hour, or the time
 * since the last collection when that is longer (a pause, a first load that took over an hour),
 * so no price change is left out of the history. The API also returns the price that was in
 * effect at the start, so every run sees every type and AZ.
 * A layer without the price window (the first run, the first run of this version, the run after a
 * backfill) makes the request cover the window as well. Points already stored are not written
 * again: only a record newer than the latest one of its series becomes a point.
 * Nothing is written when the EC2 call fails. The snapshot is rebuilt last: when that fails the
 * run is reported as failed, and the layer it wrote is used by the next run.
 */
export async function runPrices(deps: Deps, region: string): Promise<JobResult> {
  const now = deps.now();
  const layer = await readJsonGz<PricesLayer>(deps.objects, pricesLayerKey(region));
  const records: SpotPriceRecord[] = [];
  const lookback = layer?.window ? LOOKBACK_SEC : WINDOW_SEC + LOOKBACK_SEC;
  const since = Math.max(now - MAX_LOOKBACK_SEC, Math.min(now - lookback, layer?.updatedAt ?? now));
  for await (const page of deps.ec2.spotPriceHistory(region, { startTime: new Date(since * 1000) })) {
    records.push(...page);
  }
  const { latest, points } = diffPrices(layer?.latest ?? {}, records);

  const writes: Array<{ pk: string; day: string; points: SeriesPoint[] }> = [];
  let count = 0;
  for (const [key, list] of points) {
    const sep = key.indexOf('|');
    const pk = priceSeriesPk(region, key.slice(0, sep), key.slice(sep + 1));
    for (const [day, dayPoints] of groupByDay(list)) writes.push({ pk, day, points: dayPoints });
    count += list.length;
  }
  await mapLimit(writes, WRITE_CONCURRENCY, (w) => deps.table.appendPoints(w.pk, w.day, w.points));

  const window = mergeWindow(layer?.window ?? {}, records, now - WINDOW_SEC);
  const nextLayer: PricesLayer = { region, updatedAt: now, latest, window };
  await writeJsonGz(deps.objects, pricesLayerKey(region), nextLayer);
  await writeSnapshot(deps, region);
  return { count };
}
