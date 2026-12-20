import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { FileObjectStore } from './file.js';
import { readJsonGz, writeJsonGz } from './gzip.js';
import { MemoryObjectStore, MemoryTableStore } from './memory.js';
import type { ObjectStore } from './types.js';

const dirs: string[] = [];
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), 'sm-store-'));
  dirs.push(d);
  return d;
};
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

const objectStores: Array<[string, () => ObjectStore]> = [
  ['MemoryObjectStore', () => new MemoryObjectStore()],
  ['FileObjectStore', () => new FileObjectStore(tempDir())],
];

describe.each(objectStores)('ObjectStore contract: %s', (_name, make) => {
  const meta = { contentType: 'application/json', contentEncoding: 'gzip' as const, metadata: { 'built-at': '1' } };

  it('reports a missing key', async () => {
    expect(await make().get('a')).toEqual({ status: 'missing' });
  });
  it('returns body, etag and metadata after a put', async () => {
    const s = make();
    const buf = Buffer.from('hello');
    const { etag } = await s.put('dir/a', buf, meta);
    const got = await s.get('dir/a');
    expect(got).toMatchObject({ status: 'ok', etag, metadata: { 'built-at': '1' } });
    expect(got.status === 'ok' && got.body.equals(buf)).toBe(true);
  });
  it('answers not-modified for a matching etag', async () => {
    const s = make();
    const { etag } = await s.put('a', Buffer.from('hello'), meta);
    expect(await s.get('a', { ifNoneMatch: etag })).toEqual({ status: 'not-modified' });
    expect((await s.get('a', { ifNoneMatch: 'other' })).status).toBe('ok');
  });
  it('changes the etag when the bytes change', async () => {
    const s = make();
    const first = await s.put('a', Buffer.from('one'), meta);
    const second = await s.put('a', Buffer.from('two'), meta);
    expect(second.etag).not.toBe(first.etag);
  });
  it('round-trips JSON through gzip', async () => {
    const s = make();
    const value = { region: 'x', latest: { 'm7g.large': { a: [1, 0.5] } } };
    await writeJsonGz(s, 'state/x.json.gz', value, { 'built-at': '42' });
    expect(await readJsonGz(s, 'state/x.json.gz')).toEqual(value);
    expect(await s.get('state/x.json.gz')).toMatchObject({ metadata: { 'built-at': '42' } });
    expect(await readJsonGz(s, 'state/none.json.gz')).toBeNull();
  });
});

describe('TableStore contract: MemoryTableStore', () => {
  it('appends points to one day item', async () => {
    const t = new MemoryTableStore();
    await t.appendPoints('P#x', '2026-12-19', [[10, 1.5]]);
    await t.appendPoints('P#x', '2026-12-19', [[20, 1.6]]);
    expect(await t.queryDays('P#x', '2026-12-19', '2026-12-19')).toEqual([
      { pk: 'P#x', day: '2026-12-19', points: [[10, 1.5], [20, 1.6]] },
    ]);
  });
  it('overwrites a day with putDays and queries an inclusive ascending range', async () => {
    const t = new MemoryTableStore();
    await t.appendPoints('P#x', '2026-12-18', [[1, 9]]);
    await t.putDays([
      { pk: 'P#x', day: '2026-12-19', points: [[30, 3]] },
      { pk: 'P#x', day: '2026-12-18', points: [[5, 2]] },
      { pk: 'P#x', day: '2026-12-17', points: [[2, 1]] },
      { pk: 'P#x', day: '2026-12-20', points: [[40, 4]] },
    ]);
    const days = await t.queryDays('P#x', '2026-12-18', '2026-12-19');
    expect(days).toEqual([
      { pk: 'P#x', day: '2026-12-18', points: [[5, 2]] },
      { pk: 'P#x', day: '2026-12-19', points: [[30, 3]] },
    ]);
  });
  it('returns an empty list for a partition with no items', async () => {
    expect(await new MemoryTableStore().queryDays('P#none', '2026-01-01', '2026-12-31')).toEqual([]);
  });
  it('stores and reads plain items', async () => {
    const t = new MemoryTableStore();
    await t.putItem('M#collect', 'prices#r1', { okAt: 5, count: 3, errAt: null, err: null });
    expect(await t.getItem('M#collect', 'prices#r1')).toEqual({ okAt: 5, count: 3, errAt: null, err: null });
    expect(await t.getItem('M#collect', 'prices#r2')).toBeNull();
  });
  it('filters queryItems by sort key prefix', async () => {
    const t = new MemoryTableStore();
    await t.putItem('C#score', 'us-east-1#t:g6e.xlarge', { state: 'active' });
    await t.putItem('C#score', 'us-east-1#f:m7g', { state: 'pending' });
    await t.putItem('C#score', 'us-west-2#f:m7g', { state: 'pending' });
    const east = await t.queryItems<{ state: string }>('C#score', 'us-east-1#');
    expect(east.map((i) => i.sk)).toEqual(['us-east-1#f:m7g', 'us-east-1#t:g6e.xlarge']);
    expect((await t.queryItems('C#score')).length).toBe(3);
  });
  it('writes an item only when its key is free', async () => {
    const t = new MemoryTableStore();
    expect(await t.putItemIfAbsent('V#seen', 'a', { at: 1 })).toBe(true);
    expect(await t.putItemIfAbsent('V#seen', 'a', { at: 2 })).toBe(false);
    expect(await t.getItem('V#seen', 'a')).toEqual({ at: 1 });
    expect(await t.putItemIfAbsent('V#seen', 'b', { at: 3 })).toBe(true);
  });
  it('adds to a number and returns the new value, setting the other attributes once', async () => {
    const t = new MemoryTableStore();
    expect(await t.addToItem('V#meta', 'total', 'n', 1, { since: 100 })).toBe(1);
    expect(await t.addToItem('V#meta', 'total', 'n', 2, { since: 200 })).toBe(3);
    expect(await t.getItem('V#meta', 'total')).toEqual({ n: 3, since: 100 });
  });
  it('survives save and load', async () => {
    const path = join(tempDir(), 'table.json');
    const t = new MemoryTableStore();
    await t.appendPoints('P#x', '2026-12-19', [[10, 1.5]]);
    await t.putItem('M#collect', 'prices#r1', { okAt: 5 });
    t.save(path);
    const loaded = MemoryTableStore.load(path);
    expect(await loaded.queryDays('P#x', '2026-12-19', '2026-12-19')).toEqual([{ pk: 'P#x', day: '2026-12-19', points: [[10, 1.5]] }]);
    expect(await loaded.getItem('M#collect', 'prices#r1')).toEqual({ okAt: 5 });
  });
  it('loads an empty store when the file does not exist', async () => {
    const loaded = MemoryTableStore.load(join(tempDir(), 'missing.json'));
    expect(await loaded.queryItems('M#collect')).toEqual([]);
  });
});
