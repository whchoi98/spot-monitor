import { gunzipSync } from 'node:zlib';
import { REGIONS } from '@spot-monitor/shared';
import type { AccuracyFile, InstanceCatalog, RegionForecast, RegionSnapshot } from '@spot-monitor/shared';
import { FORECAST_ACCURACY_KEY, INSTANCE_CATALOG_KEY, MODEL_CATALOG_KEY, forecastLatestKey, snapshotKey } from '@spot-monitor/store';
import type { ObjectStore } from '@spot-monitor/store';

export interface CachedObject {
  /** the bytes as stored: gzip JSON */
  body: Buffer;
  etag: string;
  metadata: Record<string, string>;
  /** when this version was downloaded */
  fetchedAt: number;
}

/** The objects the API serves: the snapshot of each region and the instance catalog. */
export const cacheKeys = (): string[] => [
  ...REGIONS.map((r) => snapshotKey(r.code)), INSTANCE_CATALOG_KEY, MODEL_CATALOG_KEY,
  // the forecast of each region and the error sums of the forecasts
  ...REGIONS.map((r) => forecastLatestKey(r.code)), FORECAST_ACCURACY_KEY,
];

/**
 * Keeps the newest version of a few objects in memory. A refresh asks the store with the ETag it
 * has, so an unchanged object is not downloaded again. A failing store changes nothing: the last
 * version stays available, and its age shows how old it is.
 */
export class ObjectCache {
  private readonly objects = new Map<string, CachedObject>();
  private readonly okAt = new Map<string, number>();
  private running: Promise<void> | null = null;
  private timer: NodeJS.Timeout | null = null;
  private parsedCatalog: { etag: string; value: InstanceCatalog } | null = null;
  private readonly parsed = new Map<string, { etag: string; value: unknown }>();

  constructor(
    private readonly store: ObjectStore,
    private readonly keys: string[],
    /** epoch seconds */
    private readonly now: () => number,
    private readonly onError?: (key: string, err: unknown) => void,
  ) {}

  /** Checks every key once. Never throws; a call while a refresh is running joins that refresh. */
  refresh(): Promise<void> {
    this.running ??= this.refreshAll().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async refreshAll(): Promise<void> {
    await Promise.all(
      this.keys.map(async (key) => {
        try {
          const cached = this.objects.get(key);
          const res = await this.store.get(key, cached ? { ifNoneMatch: cached.etag } : undefined);
          if (res.status === 'missing') return;
          const now = this.now();
          if (res.status === 'ok') this.objects.set(key, { body: res.body, etag: res.etag, metadata: res.metadata, fetchedAt: now });
          this.okAt.set(key, now);
        } catch (err) {
          this.onError?.(key, err);
        }
      }),
    );
  }

  start(intervalMs = 60_000): void {
    this.stop();
    this.timer = setInterval(() => void this.refresh(), intervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  get(key: string): CachedObject | null {
    return this.objects.get(key) ?? null;
  }

  /** When the store last answered for this key, with or without a new version. */
  lastOkAt(key: string): number | null {
    return this.okAt.get(key) ?? null;
  }

  /** The parsed instance catalog; parsed once per version. */
  catalog(): InstanceCatalog | null {
    const cached = this.objects.get(INSTANCE_CATALOG_KEY);
    if (!cached) return null;
    if (this.parsedCatalog?.etag !== cached.etag) {
      try {
        this.parsedCatalog = { etag: cached.etag, value: JSON.parse(gunzipSync(cached.body).toString('utf8')) as InstanceCatalog };
      } catch (err) {
        this.onError?.(INSTANCE_CATALOG_KEY, err);
      }
    }
    return this.parsedCatalog?.value ?? null;
  }

  /** An object as JSON, parsed once per version. A version that cannot be read leaves the last one that could. */
  private json<T>(key: string): T | null {
    const cached = this.objects.get(key);
    if (!cached) return null;
    const had = this.parsed.get(key);
    if (had?.etag === cached.etag) return had.value as T;
    try {
      const value = JSON.parse(gunzipSync(cached.body).toString('utf8')) as T;
      this.parsed.set(key, { etag: cached.etag, value });
      return value;
    } catch (err) {
      this.onError?.(key, err);
      return had ? (had.value as T) : null;
    }
  }

  /** The forecast object of a region; null before the first forecast run wrote one. */
  forecast(region: string): RegionForecast | null {
    return this.json<RegionForecast>(forecastLatestKey(region));
  }

  /** The error sums of the forecasts; null before the first evaluation. */
  accuracy(): AccuracyFile | null {
    return this.json<AccuracyFile>(FORECAST_ACCURACY_KEY);
  }

  /** The snapshot of a region, parsed when something asks for it. */
  snapshot(region: string): RegionSnapshot | null {
    return this.json<RegionSnapshot>(snapshotKey(region));
  }
}
