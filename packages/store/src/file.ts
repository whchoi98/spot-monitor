import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { contentEtag } from './memory.js';
import type { ObjectMeta, ObjectResult, ObjectStore } from './types.js';

/** Objects as files under one folder, for local runs and screen tests. Metadata sits in `<key>.meta.json`. */
export class FileObjectStore implements ObjectStore {
  constructor(private readonly dir: string) {}

  async get(key: string, opts?: { ifNoneMatch?: string }): Promise<ObjectResult> {
    const path = join(this.dir, key);
    if (!existsSync(path)) return { status: 'missing' };
    const body = readFileSync(path);
    const etag = contentEtag(body);
    if (opts?.ifNoneMatch === etag) return { status: 'not-modified' };
    const metaPath = `${path}.meta.json`;
    const meta = existsSync(metaPath) ? (JSON.parse(readFileSync(metaPath, 'utf8')) as ObjectMeta) : null;
    return { status: 'ok', body, etag, metadata: meta?.metadata ?? {} };
  }

  async put(key: string, body: Buffer, meta: ObjectMeta): Promise<{ etag: string }> {
    const path = join(this.dir, key);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, body);
    writeFileSync(`${path}.meta.json`, JSON.stringify(meta));
    return { etag: contentEtag(body) };
  }
}
