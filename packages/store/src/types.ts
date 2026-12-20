import type { SeriesPoint } from '@spot-monitor/shared';

export type ObjectResult =
  | { status: 'ok'; body: Buffer; etag: string; metadata: Record<string, string> }
  | { status: 'not-modified' }
  | { status: 'missing' };

export interface ObjectMeta {
  contentType: string;
  contentEncoding?: 'gzip';
  metadata?: Record<string, string>;
}

export interface ObjectStore {
  get(key: string, opts?: { ifNoneMatch?: string }): Promise<ObjectResult>;
  put(key: string, body: Buffer, meta: ObjectMeta): Promise<{ etag: string }>;
}

/** One day of one series. */
export interface DayItem {
  pk: string;
  day: string;
  points: SeriesPoint[];
}

export interface TableStore {
  /** Appends to the day item, creating it when missing. */
  appendPoints(pk: string, day: string, points: SeriesPoint[]): Promise<void>;
  /** Overwrites whole day items. */
  putDays(items: DayItem[]): Promise<void>;
  /** Inclusive on both ends, ascending by day. */
  queryDays(pk: string, fromDay: string, toDay: string): Promise<DayItem[]>;
  getItem<T extends object>(pk: string, sk: string): Promise<T | null>;
  putItem(pk: string, sk: string, attrs: object): Promise<void>;
  queryItems<T extends object>(pk: string, skPrefix?: string): Promise<Array<T & { sk: string }>>;
  /** Writes the item only when no item has its key. True when it was written. */
  putItemIfAbsent(pk: string, sk: string, attrs: object): Promise<boolean>;
  /**
   * Adds `by` to a number attribute, which starts at 0, and returns the new value. The attributes
   * of `once` are set only where the item does not have them yet.
   */
  addToItem(pk: string, sk: string, field: string, by: number, once?: Record<string, string | number>): Promise<number>;
}
