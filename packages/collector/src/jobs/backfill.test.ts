import type { InstanceCatalog } from '@spot-monitor/shared';
import { INSTANCE_CATALOG_KEY, pricesLayerKey, priceSeriesPk, readJsonGz, writeJsonGz } from '@spot-monitor/store';
import { describe, expect, it } from 'vitest';
import type { PricesLayer } from '../layers.js';
import { fakeDeps } from '../testing/fakes.js';
import { runBackfill } from './backfill.js';

const R = 'us-east-1';
const NOW = 1797724900; // 2026-12-20T00:01:40Z
const DAY19 = 1797638400; // 2026-12-19T00:00:00Z

function setup(typeCount: number) {
  const calls: string[][] = [];
  const windows: Array<{ start: number; end: number | undefined }> = [];
  const deps = fakeDeps({
    now: NOW,
    ec2: {
      async *spotPriceHistory(_region, args) {
        calls.push(args.instanceTypes ?? []);
        windows.push({ start: args.startTime.getTime() / 1000, end: args.endTime ? args.endTime.getTime() / 1000 : undefined });
        // newest first, the way the API answers, split over two pages
        const page = (args.instanceTypes ?? []).flatMap((type) => [
          { type, az: 'us-east-1a', ts: DAY19 + 86400 + 10, price: 0.3 },
          { type, az: 'us-east-1a', ts: DAY19 + 7200, price: 0.2 },
          { type, az: 'us-east-1a', ts: DAY19 + 3600, price: 0.1 },
          { type, az: 'us-east-1b', ts: DAY19 + 100, price: 0.9 },
        ]);
        yield page.slice(0, Math.ceil(page.length / 2));
        yield page.slice(Math.ceil(page.length / 2));
      },
    },
  });
  const types = Array.from({ length: typeCount }, (_, i) => `t${String(i).padStart(3, '0')}.large`);
  const catalog: InstanceCatalog = {
    builtAt: 1, specs: {},
    regions: { [R]: { azs: { 'use1-az1': 'us-east-1a', 'use1-az2': 'us-east-1b' }, offerings: Object.fromEntries(types.map((t) => [t, ['use1-az1']])), onDemand: {} } },
  };
  return { deps, calls, windows, catalog, types };
}

describe('runBackfill', () => {
  it('asks for 90 days in chunks of 40 types', async () => {
    const { deps, calls, windows, catalog } = setup(85);
    await writeJsonGz(deps.objects, INSTANCE_CATALOG_KEY, catalog);
    await runBackfill(deps, R);
    expect(calls.map((c) => c.length)).toEqual([40, 40, 5]);
    expect(windows[0]).toEqual({ start: NOW - 90 * 86400, end: NOW });
  });
  it('writes one sorted day item per series and day, and the newest point as latest', async () => {
    const { deps, catalog } = setup(2);
    await writeJsonGz(deps.objects, INSTANCE_CATALOG_KEY, catalog);
    expect(await runBackfill(deps, R, { chunkTypes: 1 })).toEqual({ count: 8 });
    const pk = priceSeriesPk(R, 't000.large', 'us-east-1a');
    expect(await deps.table.queryDays(pk, '2026-12-01', '2026-12-31')).toEqual([
      { pk, day: '2026-12-19', points: [[DAY19 + 3600, 0.1], [DAY19 + 7200, 0.2]] },
      { pk, day: '2026-12-20', points: [[DAY19 + 86400 + 10, 0.3]] },
    ]);
    const layer = (await readJsonGz<PricesLayer>(deps.objects, pricesLayerKey(R)))!;
    expect(layer.updatedAt).toBe(NOW);
    expect(layer.latest['t001.large']).toEqual({ 'us-east-1a': [DAY19 + 86400 + 10, 0.3], 'us-east-1b': [DAY19 + 100, 0.9] });
  });
  it('leaves the table and the layer identical when it runs twice', async () => {
    const { deps, catalog } = setup(3);
    await writeJsonGz(deps.objects, INSTANCE_CATALOG_KEY, catalog);
    await runBackfill(deps, R);
    const pk = priceSeriesPk(R, 't002.large', 'us-east-1a');
    const days = await deps.table.queryDays(pk, '2026-12-01', '2026-12-31');
    const layer = await readJsonGz<PricesLayer>(deps.objects, pricesLayerKey(R));
    await runBackfill(deps, R);
    expect(await deps.table.queryDays(pk, '2026-12-01', '2026-12-31')).toEqual(days);
    expect(await readJsonGz<PricesLayer>(deps.objects, pricesLayerKey(R))).toEqual(layer);
  });
  it('fails with a clear message when the catalog has no entry for the region', async () => {
    const { deps } = setup(1);
    await expect(runBackfill(deps, R)).rejects.toThrow(/catalog/i);
  });
});
