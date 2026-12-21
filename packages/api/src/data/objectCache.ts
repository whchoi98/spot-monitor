import { gunzipSync } from 'node:zlib';
import { REGIONS, isModelCatalog } from '@spot-monitor/shared';
import type { AccuracyFile, InstanceCatalog, ModelCatalog, RegionForecast, RegionSnapshot } from '@spot-monitor/shared';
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

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Whether a stored value can be read as the snapshot of a region: the fields the readers go through are there. */
function isSnapshot(value: unknown): value is RegionSnapshot {
  return (
    isObject(value) &&
    typeof value['region'] === 'string' &&
    typeof value['builtAt'] === 'number' &&
    Number.isFinite(value['builtAt']) &&
    isObject(value['scoreConfigs']) &&
    Array.isArray(value['types']) &&
    value['types'].every((t) => isObject(t) && typeof t['type'] === 'string' && Array.isArray(t['azs']))
  );
}

/** One parsed version of an object; null when that version could not be read. */
interface Parsed<T> {
  etag: string;
  value: T | null;
}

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
  private readonly parsedSnapshots = new Map<string, Parsed<RegionSnapshot>>();
  private parsedModels: Parsed<ModelCatalog> | null = null;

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

  /**
   * The parsed snapshot of a region, for the readers inside the API (the forecast routes, the tools
   * of the chat); the snapshot route hands on the stored bytes. Parsed once per version. A version
   * that cannot be unpacked, parsed or is not a snapshot is reported once and leaves the last
   * version that was one. Null before the first valid version; never throws.
   */
  snapshot(code: string): RegionSnapshot | null {
    const key = snapshotKey(code);
    const cached = this.objects.get(key);
    if (!cached) return null;
    const had = this.parsedSnapshots.get(key);
    if (had?.etag === cached.etag) return had.value;
    const value = this.parse(key, cached, isSnapshot) ?? had?.value ?? null;
    this.parsedSnapshots.set(key, { etag: cached.etag, value });
    return value;
  }

  /** The parsed model catalog: parsed once per version, null for a version that is not one; never throws. */
  models(): ModelCatalog | null {
    const cached = this.objects.get(MODEL_CATALOG_KEY);
    if (!cached) return null;
    if (this.parsedModels?.etag !== cached.etag) this.parsedModels = { etag: cached.etag, value: this.parse(MODEL_CATALOG_KEY, cached, isModelCatalog) };
    return this.parsedModels.value;
  }

  /** The value of one version, or null with one report when it cannot be unpacked, parsed or does not have the shape. */
  private parse<T>(key: string, cached: CachedObject, is: (value: unknown) => value is T): T | null {
    try {
      const value: unknown = JSON.parse(gunzipSync(cached.body).toString('utf8'));
      if (is(value)) return value;
      this.onError?.(key, new Error('the stored object does not have the expected shape'));
    } catch (err) {
      this.onError?.(key, err);
    }
    return null;
  }
}
