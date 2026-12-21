import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HOME_REGION, REGIONS, REGION_SCORE_KEY, dayKey, scoreSeriesId } from '@spot-monitor/shared';
import {
  FORECAST_ACCURACY_KEY, FORECAST_BACKTEST_KEY, FileObjectStore, INSTANCE_CATALOG_KEY, MODEL_CATALOG_KEY, MemoryTableStore, PK_COLLECT, PK_SCORE_CONFIG, SK_EXPLAIN, SK_ROLLOUT,
  collectSk, forecastHistoryKey, forecastLatestKey, forecastPk, priceSeriesPk, readJsonGz, scoreConfigSk, scoreSeriesPk, snapshotKey,
} from '@spot-monitor/store';
import { PK_CHAT_USAGE, chatUsageSk } from '@spot-monitor/store';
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
  it('has the use of the chat of today: three questions and five model calls', async () => {
    expect(await table.getItem(PK_CHAT_USAGE, chatUsageSk(dayKey(NOW)))).toMatchObject({ questions: 3, calls: 5 });
    expect(await table.getItem(PK_CHAT_USAGE, chatUsageSk(dayKey(NOW - DAY)))).toBeNull();
  });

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
    expect(byType['g6e.4xlarge'].azs.some((az) => az.spot != null)).toBe(true);
    expect(byType['g6e.4xlarge'].score).not.toBeNull();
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

  it('scores: every GPU type is collected, the family waits in every region after a limit error, a small family and an old generation are left out', async () => {
    const states = await table.queryItems(PK_SCORE_CONFIG);
    const gpu = states.filter((s) => s.kind === 'type');
    expect(gpu).toHaveLength(4 * codes.length);
    expect(gpu.every((s) => s.state === 'active')).toBe(true);
    // one request names every region
    expect(gpu.every((s) => s.req.endsWith(`@${[...codes].sort().join(',')}`))).toBe(true);

    const families = states.filter((s) => s.kind === 'family');
    expect(families.filter((s) => s.state === 'active')).toHaveLength(0);
    expect(families.filter((s) => s.state === 'skipped' && s.reason === 'fewer-than-3-sizes').map((s) => s.sk).sort()).toEqual(codes.map((code) => scoreConfigSk(code, 'f:c6g')).sort());
    expect(families.filter((s) => s.state === 'skipped' && s.reason === 'old-generation').map((s) => s.sk).sort()).toEqual(codes.map((code) => scoreConfigSk(code, 'f:t4g')).sort());
    const waiting = families.filter((s) => s.state === 'pending');
    expect(waiting.map((s) => s.sk).sort()).toEqual(codes.map((code) => scoreConfigSk(code, 'f:m7g')).sort());
    expect(waiting.every((s) => s.lastErrKind === 'limit')).toBe(true);

    const rollout = await table.getItem(PK_COLLECT, SK_ROLLOUT);
    expect(rollout.lastLimitErrAt).not.toBeNull();
    expect(rollout.gpuAllActiveAt).not.toBeNull();
    expect(rollout.lastRunAt).toBeLessThanOrEqual(NOW);
  });

  it('scores: a type has the score of its region, except one type in the region the answer leaves out', async () => {
    for (const code of codes) {
      const snapshot = await readJsonGz(objects, snapshotKey(code));
      const byType = Object.fromEntries(snapshot.types.map((t) => [t.type, t]));
      expect(byType['g6e.4xlarge'].score, code).toBeGreaterThanOrEqual(1);
      expect(byType['g6e.4xlarge'].score, code).toBeLessThanOrEqual(10);
      expect(NOW - byType['g6e.4xlarge'].scoreAt, code).toBeLessThanOrEqual(30 * MINUTE);
      expect(byType['g6e.4xlarge'].azs.every((az) => az.score === null), code).toBe(true);
      expect(snapshot.scoreConfigs['t:p5.48xlarge'].state, code).toBe('active');
      if (code === pricesFail) expect(byType['p5.48xlarge'].score).toBeNull();
      else expect(byType['p5.48xlarge'].score, code).toBeGreaterThanOrEqual(1);
      expect(byType['m7g.large'].score, code).toBeNull();
    }
  });

  it('models: the recorded models, one with its structure and GGUF versions and one behind a gate, and a repository that was left out', async () => {
    const catalog = await readJsonGz(objects, MODEL_CATALOG_KEY);
    expect(catalog.builtAt).toBe(NOW - 3 * HOUR);
    expect(catalog.models.map((m) => m.id)).toEqual(['Qwen/Qwen2.5-7B-Instruct', 'google/gemma-2-9b-it']);
    const [qwen, gemma] = catalog.models;
    expect(qwen.name).toBe('Qwen2.5 7B Instruct');
    expect(qwen.arch).toEqual({ layers: 28, kvHeads: 4, headDim: 128, maxContext: 32768 });
    expect(qwen.gated).toBe(false);
    expect(qwen.variants.map((v) => v.id)).toEqual(['orig', 'gguf-q4_k_m', 'gguf-q5_k_m', 'gguf-q6_k', 'gguf-q8_0']);
    expect(qwen.variants.find((v) => v.id === 'gguf-q4_k_m')).toMatchObject({ format: 'gguf', label: 'Q4_K_M', bytes: 4683074240 });
    expect(gemma.gated).toBe(true);
    expect(gemma.arch).toBeNull();
    expect(gemma.variants.map((v) => v.id)).toEqual(['orig']);
    // a quantized repository without a recording: Hugging Face refuses one that is not there
    expect(catalog.skipped).toEqual([{ repo: 'Qwen/Qwen2.5-7B-Instruct-AWQ', reason: 'not-found' }]);

    const status = await collect('models', 'all');
    expect(NOW - status.okAt).toBe(3 * HOUR);
    expect(status.count).toBe(2);
    expect(status.errAt).toBeNull();
  });

  it('forecast: every region has a forecast of the current hour made without a model, the copy of the day, the backtest and the errors', async () => {
    const asOf = Math.floor(NOW / HOUR) * HOUR;
    for (const code of codes) {
      const forecast = await readJsonGz(objects, forecastLatestKey(code));
      expect(forecast.generatedAt, code).toBe(asOf);
      expect(forecast.model, code).toBe('chronos-3-base@test');
      const azs = Object.values(forecast.prices['g6e.4xlarge'] ?? {});
      expect(azs.length, code).toBeGreaterThan(0);
      for (const series of azs) {
        expect(series.q).toHaveLength(9);
        expect(series.q.every(([low, mid, high]) => low <= mid && mid <= high)).toBe(true);
      }
      expect(await readJsonGz(objects, forecastHistoryKey(dayKey(NOW), code)), code).toEqual(forecast);
    }
    expect(await readJsonGz(objects, FORECAST_BACKTEST_KEY)).not.toBeNull();
    const accuracy = await readJsonGz(objects, FORECAST_ACCURACY_KEY);
    expect(accuracy.price.gpu['24h'].n).toBeGreaterThan(0);
    expect(accuracy.price.general['24h'].n).toBeGreaterThan(0);
    const status = await collect('forecast', 'all');
    expect(status.okAt).toBe(NOW);
    expect(status.errAt).toBeNull();
    expect(status.count).toBeGreaterThan(0);
  });

  it('forecast: the score history is 15 days for one type, 2 days for another and 3 hours for a third, which gets no forecast', async () => {
    const forecast = await readJsonGz(objects, forecastLatestKey(first));
    expect(forecast.scores['t:g6e.4xlarge'].days).toBe(15);
    expect(forecast.scores['t:g5.12xlarge'].days).toBe(2);
    expect(forecast.scores['t:g7e.2xlarge']).toBeUndefined();
    expect(forecast.skipped[scoreSeriesId(first, 't:g7e.2xlarge')]).toBe('short');
    const days = await table.queryDays(scoreSeriesPk(first, 't:g7e.2xlarge', REGION_SCORE_KEY), dayKey(NOW - 30 * DAY), dayKey(NOW));
    const points = days.flatMap((d) => d.points);
    expect(points.length).toBeGreaterThan(0);
    expect(points[0][0]).toBeGreaterThanOrEqual(NOW - 3 * HOUR);
    // the type still has its score on the status screen
    const snapshot = await readJsonGz(objects, snapshotKey(first));
    expect(snapshot.types.find((t) => t.type === 'g7e.2xlarge').score).not.toBeNull();
  });

  it('forecast: a type whose price has not changed for 90 days keeps its price and gets a forecast from that price over the full history', async () => {
    const snapshot = await readJsonGz(objects, snapshotKey(first));
    expect(snapshot.types.find((t) => t.type === 'm7g.xlarge').azs.some((az) => az.spot != null)).toBe(true);
    const catalog = await readJsonGz(objects, INSTANCE_CATALOG_KEY);
    const az = catalog.regions[first].azs[catalog.regions[first].offerings['m7g.xlarge'][0]];
    const days = await table.queryDays(priceSeriesPk(first, 'm7g.xlarge', az), dayKey(NOW - 200 * DAY), dayKey(NOW));
    const points = days.flatMap((d) => d.points);
    expect(points.length).toBeGreaterThan(0);
    expect(points.every(([at]) => at <= NOW - 90 * DAY)).toBe(true);
    expect(new Set(points.map(([, price]) => price)).size).toBe(1);
    const forecast = await readJsonGz(objects, forecastLatestKey(first));
    const stored = forecast.prices['m7g.xlarge'][az];
    expect(stored.days).toBe(90);
    expect(stored.last).toBe(points[0][1]);
    expect(Object.keys(forecast.skipped).filter((id) => id.includes('m7g.xlarge'))).toEqual([]);
  });

  it('forecast: the pairs of the daily list have an explanation, the others none', async () => {
    expect(await table.getItem(forecastPk(HOME_REGION, 'g6e.4xlarge'), SK_EXPLAIN)).toBeTruthy();
    expect(await table.getItem(forecastPk(first, 'm7g.large'), SK_EXPLAIN)).toBeTruthy();
    expect(await table.getItem(forecastPk(HOME_REGION, 'g5.12xlarge'), SK_EXPLAIN)).toBeFalsy();
  });

  it('gives the same data for the same time', async () => {
    const again = join(root, 'again');
    await makeDevData({ outDir: again, now: NOW });
    expect(readFileSync(join(again, 'table.json'), 'utf8')).toBe(readFileSync(join(dir, 'table.json'), 'utf8'));
    for (const code of codes) {
      expect(await readJsonGz(new FileObjectStore(again), snapshotKey(code))).toEqual(await readJsonGz(objects, snapshotKey(code)));
    }
    expect(await readJsonGz(new FileObjectStore(again), MODEL_CATALOG_KEY)).toEqual(await readJsonGz(objects, MODEL_CATALOG_KEY));
    for (const code of codes) {
      expect(await readJsonGz(new FileObjectStore(again), forecastLatestKey(code))).toEqual(await readJsonGz(objects, forecastLatestKey(code)));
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
