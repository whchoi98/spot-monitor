import { gunzipSync, gzipSync } from 'node:zlib';
import type { ObjectStore } from './types.js';

/** Reads a gzip JSON object. Null when the key does not exist. */
export async function readJsonGz<T>(store: ObjectStore, key: string): Promise<T | null> {
  const res = await store.get(key);
  if (res.status !== 'ok') return null;
  return JSON.parse(gunzipSync(res.body).toString('utf8')) as T;
}

export async function writeJsonGz(
  store: ObjectStore,
  key: string,
  value: unknown,
  metadata?: Record<string, string>,
): Promise<{ etag: string }> {
  const body = gzipSync(Buffer.from(JSON.stringify(value), 'utf8'));
  return store.put(key, body, { contentType: 'application/json', contentEncoding: 'gzip', ...(metadata ? { metadata } : {}) });
}
