import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { SeriesPoint } from '@spot-monitor/shared';
import type { DayItem, ObjectMeta, ObjectResult, ObjectStore, TableStore } from './types.js';

export const contentEtag = (body: Buffer): string => createHash('sha256').update(body).digest('hex').slice(0, 16);

export class MemoryObjectStore implements ObjectStore {
  private readonly objects = new Map<string, { body: Buffer; etag: string; metadata: Record<string, string> }>();

  async get(key: string, opts?: { ifNoneMatch?: string }): Promise<ObjectResult> {
    const o = this.objects.get(key);
    if (!o) return { status: 'missing' };
    if (opts?.ifNoneMatch === o.etag) return { status: 'not-modified' };
    return { status: 'ok', body: o.body, etag: o.etag, metadata: { ...o.metadata } };
  }

  async put(key: string, body: Buffer, meta: ObjectMeta): Promise<{ etag: string }> {
    const etag = contentEtag(body);
    this.objects.set(key, { body, etag, metadata: { ...(meta.metadata ?? {}) } });
    return { etag };
  }
}

type Attrs = Record<string, unknown>;

/** In-memory table for tests and local runs. `save` and `load` keep it in one JSON file. */
export class MemoryTableStore implements TableStore {
  private readonly parts = new Map<string, Map<string, Attrs>>();

  static load(path: string): MemoryTableStore {
    const store = new MemoryTableStore();
    if (!existsSync(path)) return store;
    const data = JSON.parse(readFileSync(path, 'utf8')) as Record<string, Record<string, Attrs>>;
    for (const [pk, items] of Object.entries(data)) store.parts.set(pk, new Map(Object.entries(items)));
    return store;
  }

  save(path: string): void {
    const data: Record<string, Record<string, Attrs>> = {};
    for (const [pk, items] of this.parts) data[pk] = Object.fromEntries(items);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(data));
  }

  private part(pk: string): Map<string, Attrs> {
    let p = this.parts.get(pk);
    if (!p) {
      p = new Map();
      this.parts.set(pk, p);
    }
    return p;
  }

  async appendPoints(pk: string, day: string, points: SeriesPoint[]): Promise<void> {
    const part = this.part(pk);
    const existing = (part.get(day)?.['pts'] as SeriesPoint[] | undefined) ?? [];
    part.set(day, { pts: [...existing, ...points] });
  }

  async putDays(items: DayItem[]): Promise<void> {
    for (const item of items) this.part(item.pk).set(item.day, { pts: [...item.points] });
  }

  async queryDays(pk: string, fromDay: string, toDay: string): Promise<DayItem[]> {
    const part = this.parts.get(pk);
    if (!part) return [];
    return [...part.entries()]
      .filter(([sk]) => sk >= fromDay && sk <= toDay)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([sk, attrs]) => ({ pk, day: sk, points: (attrs['pts'] as SeriesPoint[] | undefined) ?? [] }));
  }

  async getItem<T extends object>(pk: string, sk: string): Promise<T | null> {
    const attrs = this.parts.get(pk)?.get(sk);
    return attrs ? (structuredClone(attrs) as T) : null;
  }

  async putItem(pk: string, sk: string, attrs: object): Promise<void> {
    this.part(pk).set(sk, structuredClone(attrs) as Attrs);
  }

  async putItemIfAbsent(pk: string, sk: string, attrs: object): Promise<boolean> {
    const part = this.part(pk);
    if (part.has(sk)) return false;
    part.set(sk, structuredClone(attrs) as Attrs);
    return true;
  }

  async addToItem(pk: string, sk: string, field: string, by: number, once: Record<string, string | number> = {}): Promise<number> {
    const part = this.part(pk);
    const item: Attrs = { ...once, ...(part.get(sk) ?? {}) };
    const current = typeof item[field] === 'number' ? (item[field] as number) : 0;
    item[field] = current + by;
    part.set(sk, item);
    return current + by;
  }

  async queryItems<T extends object>(pk: string, skPrefix?: string): Promise<Array<T & { sk: string }>> {
    const part = this.parts.get(pk);
    if (!part) return [];
    return [...part.entries()]
      .filter(([sk]) => skPrefix === undefined || sk.startsWith(skPrefix))
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([sk, attrs]) => ({ ...(structuredClone(attrs) as T), sk }));
  }
}
