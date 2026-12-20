import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REGIONS, dayKey } from '@spot-monitor/shared';
import {
  FileObjectStore, INSTANCE_CATALOG_KEY, MemoryTableStore, PK_COLLECT, PK_SCORE_CONFIG, SK_ROLLOUT, collectSk, priceSeriesPk, readJsonGz, scoreConfigSk,
  snapshotKey,
} from '@spot-monitor/store';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeDevData } from './make-dev-data.mjs';

const NOW = 1_797_700_000;
const MINUTE = 60;
const HOUR = 3600;
const DAY = 86400;
const codes = REGIONS.map((r) => r.code);
/** the regions the data gives a problem to, by their place in the list of the app */
const [first, pricesFail, catalogErr] = codes;

let root;
let dir;
let objects;
let table;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'dev-data-'));
  dir = join(root, 'data');
  await makeDevData({ outDir: dir, now: NOW });
  objects = new FileObjectStore(dir);
  table = MemoryTableStore.load(join(dir, 'table.json'));
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

const collect = (job, region) => table.getItem(PK_COLLECT, collectSk(job, region));

describe('makeDevData', () => {
  it('writes the catalog, a snapshot of every region and the table', async () => {
    expect(await readJsonGz(objects, INSTANCE_CATALOG_KEY)).not.toBeNull();
    for (const code of codes) expect(await readJsonGz(objects, snapshotKey(code)), code).not.toBeNull();
    expect(existsSync(join(dir, 'table.json'))).toBe(true);
  });

  it('lists the ten recorded types in every region', async () => {
    const catalog = await readJsonGz(objects, INSTANCE_CATALOG_KEY);
    for (const code of codes) {
      const types = Object.keys(catalog.regions[code].offerings);
      expect(types, code).toHaveLength(10);
      expect(types).toEqual(expect.arrayContaining(['g6e.4xlarge', 'p5.48xlarge', 'm7g.large', 't4g.nano']));
      // zone names carry the name of their own region
      for (const az of Object.values(catalog.regions[code].azs)) expect(az.startsWith(code), `${code} ${az}`).toBe(true);
    }
  });

  it('keeps a value that was not recorded missing', async () => {
    const snapshot = await readJsonGz(objects, snapshotKey(first));
    const byType = Object.fromEntries(snapshot.types.map((t) => [t.type, t]));
    expect(byType['m7g.large'].od).toBeGreaterThan(0);
    expect(byType['g7e.2xlarge'].od).toBeNull();
    expect(byType['g6e.4xlarge'].azs.some((az) => az.spot != null && az.score != null)).toBe(true);
  });

  it('gives a price series two weeks of history that ends before now', async () => {
    const catalog = await readJsonGz(objects, INSTANCE_CATALOG_KEY);
    const region = catalog.regions[first];
    const az = region.azs[region.offerings['g6e.4xlarge'][0]];
    const days = await table.queryDays(priceSeriesPk(first, 'g6e.4xlarge', az), dayKey(NOW - 30 * DAY), dayKey(NOW));
    const points = days.flatMap((d) => d.points);
    expect(points.length).toBeGreaterThan(20);
    expect(points[0][0]).toBeLessThanOrEqual(NOW - 13 * DAY);
    expect(points.at(-1)[0]).toBeLessThanOrEqual(NOW);
    expect(points.at(-1)[0]).toBeGreaterThan(NOW - DAY);
  });

  it('prices: one region failed and went stale, the others ran within ten minutes', async () => {
    for (const code of codes) {
      const status = await collect('prices', code);
      if (code === pricesFail) {
        expect(status.errAt).toBeGreaterThan(status.okAt);
        expect(NOW - status.okAt).toBeGreaterThan(30 * MINUTE);
        expect(status.err).toMatch(/^RequestLimitExceeded: /);
      } else {
        expect(NOW - status.okAt, code).toBeLessThanOrEqual(10 * MINUTE);
        expect(status.errAt).toBeNull();
      }
    }
  });

  it('advisor ran late, the catalog recovered from an old error, the first load and the scores are fine', async () => {
    const advisor = await collect('advisor', 'all');
    expect(NOW - advisor.okAt).toBeGreaterThan(18 * HOUR);
    expect(advisor.errAt).toBeNull();

    for (const code of codes) {
      const catalog = await collect('catalog', code);
      expect(NOW - catalog.okAt, code).toBeLessThan(HOUR);
      if (code === catalogErr) expect(catalog.errAt).toBeLessThan(catalog.okAt);
      else expect(catalog.errAt, code).toBeNull();
      const backfill = await collect('backfill', code);
      expect(NOW - backfill.okAt).toBeLessThan(HOUR);
      expect(backfill.count).toBeGreaterThan(100);
    }

    const scores = await collect('scores', 'all');
    expect(NOW - scores.okAt).toBeLessThanOrEqual(30 * MINUTE);
    expect(scores.count).toBeGreaterThan(0);
  });

  it('scores: every GPU type is collected, one family waits after a limit error, two families are left out', async () => {
    const states = await table.queryItems(PK_SCORE_CONFIG);
    const gpu = states.filter((s) => s.kind === 'type');
    expect(gpu).toHaveLength(4 * codes.length);
    expect(gpu.every((s) => s.state === 'active')).toBe(true);

    const families = states.filter((s) => s.kind === 'family');
    expect(families.filter((s) => s.state === 'active')).toHaveLength(codes.length - 1);
    expect(families.filter((s) => s.state === 'skipped' && s.reason === 'fewer-than-3-sizes')).toHaveLength(2 * codes.length);
    const waiting = families.filter((s) => s.state === 'pending');
    expect(waiting.map((s) => s.sk)).toEqual([scoreConfigSk(pricesFail, 'f:m7g')]);
    expect(waiting[0].lastErrKind).toBe('limit');

    const rollout = await table.getItem(PK_COLLECT, SK_ROLLOUT);
    expect(rollout.lastLimitErrAt).not.toBeNull();
    expect(rollout.gpuAllActiveAt).not.toBeNull();
    expect(rollout.lastRunAt).toBeLessThanOrEqual(NOW);
  });

  it('gives the same data for the same time', async () => {
    const again = join(root, 'again');
    await makeDevData({ outDir: again, now: NOW });
    expect(readFileSync(join(again, 'table.json'), 'utf8')).toBe(readFileSync(join(dir, 'table.json'), 'utf8'));
    for (const code of codes) {
      expect(await readJsonGz(new FileObjectStore(again), snapshotKey(code))).toEqual(await readJsonGz(objects, snapshotKey(code)));
    }
  });

  it('replaces a folder it made and refuses a folder it did not make', async () => {
    const mine = join(root, 'mine');
    await makeDevData({ outDir: mine, now: NOW });
    writeFileSync(join(mine, 'leftover.txt'), 'x');
    await makeDevData({ outDir: mine, now: NOW + HOUR });
    expect(existsSync(join(mine, 'leftover.txt'))).toBe(false);

    const theirs = join(root, 'theirs');
    mkdirSync(theirs);
    writeFileSync(join(theirs, 'notes.txt'), 'keep me');
    await expect(makeDevData({ outDir: theirs, now: NOW })).rejects.toThrow(/refus/i);
    expect(readFileSync(join(theirs, 'notes.txt'), 'utf8')).toBe('keep me');
  });
});
