import { gunzipSync } from 'node:zlib';
import { REGIONS } from '@spot-monitor/shared';
import type { InstanceCatalog } from '@spot-monitor/shared';
import { INSTANCE_CATALOG_KEY, MODEL_CATALOG_KEY, snapshotKey } from '@spot-monitor/store';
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
export const cacheKeys = (): string[] => [...REGIONS.map((r) => snapshotKey(r.code)), INSTANCE_CATALOG_KEY, MODEL_CATALOG_KEY];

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
}
