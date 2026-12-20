import { pricesLayerKey, priceSeriesPk, readJsonGz, writeJsonGz } from '@spot-monitor/store';
import { describe, expect, it } from 'vitest';
import type { SpotPriceRecord } from '../deps.js';
import type { PricesLayer } from '../layers.js';
import { fakeDeps, fixture, seedEmptyCatalog } from '../testing/fakes.js';
import { diffPrices, runPrices } from './prices.js';

const R = 'us-east-1';
const rec = (type: string, az: string, ts: number, price: number): SpotPriceRecord => ({ type, az, ts, price });
const pages = (...list: SpotPriceRecord[][]) => ({
  async *spotPriceHistory() {
    for (const page of list) yield page;
  },
});
const layerOf = (deps: ReturnType<typeof fakeDeps>) => readJsonGz<PricesLayer>(deps.objects, pricesLayerKey(R));

describe('diffPrices', () => {
  it('adds a point for a record newer than the latest and none when it repeats', () => {
    const first = diffPrices({}, [rec('m7g.large', 'a', 100, 0.5)]);
    expect(first.latest).toEqual({ 'm7g.large': { a: [100, 0.5] } });
    expect([...first.points]).toEqual([['m7g.large|a', [[100, 0.5]]]]);
    const again = diffPrices(first.latest, [rec('m7g.large', 'a', 100, 0.5)]);
    expect(again.points.size).toBe(0);
    expect(again.latest).toEqual(first.latest);
  });
  it('orders records of one series by time and keeps the newest as latest', () => {
    const out = diffPrices({}, [rec('m7g.large', 'a', 300, 0.7), rec('m7g.large', 'a', 200, 0.6), rec('m7g.large', 'b', 250, 0.9)]);
    expect(out.points.get('m7g.large|a')).toEqual([[200, 0.6], [300, 0.7]]);
    expect(out.latest['m7g.large']).toEqual({ a: [300, 0.7], b: [250, 0.9] });
  });
  it('ignores a record older than the latest', () => {
    const out = diffPrices({ 'm7g.large': { a: [300, 0.7] } }, [rec('m7g.large', 'a', 200, 0.6)]);
    expect(out.points.size).toBe(0);
    expect(out.latest).toEqual({ 'm7g.large': { a: [300, 0.7] } });
  });
  it('does not change the map it was given', () => {
    const latest = { 'm7g.large': { a: [100, 0.5] as [number, number] } };
    diffPrices(latest, [rec('m7g.large', 'a', 200, 0.6)]);
    expect(latest).toEqual({ 'm7g.large': { a: [100, 0.5] } });
  });
  it('keeps the price of a fixture record as a number', () => {
    const raw = fixture<{ SpotPriceHistory: Array<{ SpotPrice: string }> }>('ec2/spot-price-history.us-east-1.json').SpotPriceHistory[0]!;
    const out = diffPrices({}, [rec('x.large', 'a', 1, Number(raw.SpotPrice))]);
    expect(out.latest['x.large']!['a']![1]).toBe(Number(raw.SpotPrice));
    expect(typeof out.latest['x.large']!['a']![1]).toBe('number');
  });
});

describe('runPrices', () => {
  it('stores every record as latest on the first run and appends points under their UTC day', async () => {
    const deps = fakeDeps({
      now: 1797724900,
      ec2: pages([rec('m7g.large', 'us-east-1a', 1797724799, 0.5), rec('m7g.large', 'us-east-1a', 1797724800, 0.6)], [rec('g6e.xlarge', 'us-east-1b', 1797724000, 1.2)]),
    });
    await seedEmptyCatalog(deps);
    expect(await runPrices(deps, R)).toEqual({ count: 3 });
    const pk = priceSeriesPk(R, 'm7g.large', 'us-east-1a');
    expect(await deps.table.queryDays(pk, '2026-12-19', '2026-12-20')).toEqual([
      { pk, day: '2026-12-19', points: [[1797724799, 0.5]] },
      { pk, day: '2026-12-20', points: [[1797724800, 0.6]] },
    ]);
    expect(await layerOf(deps)).toEqual({
      region: R, updatedAt: 1797724900,
      latest: { 'm7g.large': { 'us-east-1a': [1797724800, 0.6] }, 'g6e.xlarge': { 'us-east-1b': [1797724000, 1.2] } },
      window: {
        'm7g.large': { 'us-east-1a': [[1797724799, 0.5], [1797724800, 0.6]] },
        'g6e.xlarge': { 'us-east-1b': [[1797724000, 1.2]] },
      },
    });
  });
  it('asks for the last hour, which also returns the price in effect at the start', async () => {
    let asked: Date | undefined;
    const deps = fakeDeps({
      now: 1797724900,
      ec2: {
        async *spotPriceHistory(_region, args) {
          asked = args.startTime;
          yield [];
        },
      },
    });
    await seedEmptyCatalog(deps);
    await writeJsonGz(deps.objects, pricesLayerKey(R), { region: R, updatedAt: 1797724900 - 600, latest: {}, window: {} } satisfies PricesLayer);
    await runPrices(deps, R);
    expect(asked!.getTime()).toBe((1797724900 - 3600) * 1000);
  });
  it('asks for seven days and an hour when there is no layer yet, to fill the price window', async () => {
    let asked: Date | undefined;
    const deps = fakeDeps({
      now: 1797724900,
      ec2: {
        async *spotPriceHistory(_region, args) {
          asked = args.startTime;
          yield [];
        },
      },
    });
    await seedEmptyCatalog(deps);
    await runPrices(deps, R);
    expect(asked!.getTime() / 1000).toBe(1797724900 - 7 * 86400 - 3600);
  });
  it('asks for seven days and an hour once when the layer was written before the window existed', async () => {
    const now = 1797724900;
    const asked: Date[] = [];
    const deps = fakeDeps({
      now,
      ec2: {
        async *spotPriceHistory(_region, args) {
          asked.push(args.startTime);
          yield [];
        },
      },
    });
    await seedEmptyCatalog(deps);
    await writeJsonGz(deps.objects, pricesLayerKey(R), { region: R, updatedAt: now - 600, latest: {} } satisfies PricesLayer);
    await runPrices(deps, R);
    deps.clock.now = now + 600;
    await runPrices(deps, R);
    expect(asked.map((d) => d.getTime() / 1000)).toEqual([now - 7 * 86400 - 3600, now + 600 - 3600]);
  });
  it('does not store again the points it already has when it reads seven days to fill the window', async () => {
    const now = 1797724900;
    const pk = priceSeriesPk(R, 'm7g.large', 'us-east-1a');
    const deps = fakeDeps({
      now,
      ec2: pages([rec('m7g.large', 'us-east-1a', now - 5 * 86400, 0.5), rec('m7g.large', 'us-east-1a', now - 1000, 0.6), rec('m7g.large', 'us-east-1a', now - 100, 0.7)]),
    });
    await seedEmptyCatalog(deps);
    await writeJsonGz(deps.objects, pricesLayerKey(R), {
      region: R, updatedAt: now - 600, latest: { 'm7g.large': { 'us-east-1a': [now - 1000, 0.6] } },
    } satisfies PricesLayer);
    expect(await runPrices(deps, R)).toEqual({ count: 1 });
    expect((await deps.table.queryDays(pk, '2026-01-01', '2027-12-31')).flatMap((d) => d.points)).toEqual([[now - 100, 0.7]]);
    expect((await layerOf(deps))!.window).toEqual({
      'm7g.large': { 'us-east-1a': [[now - 5 * 86400, 0.5], [now - 1000, 0.6], [now - 100, 0.7]] },
    });
  });
  it('drops from the window what is older than seven days, except the price in effect at its start', async () => {
    const now = 1797724900;
    const deps = fakeDeps({ now, ec2: pages([rec('m7g.large', 'us-east-1a', now - 60, 0.9)]) });
    await seedEmptyCatalog(deps);
    await writeJsonGz(deps.objects, pricesLayerKey(R), {
      region: R, updatedAt: now - 600, latest: { 'm7g.large': { 'us-east-1a': [now - 86400, 0.8] } },
      window: { 'm7g.large': { 'us-east-1a': [[now - 9 * 86400, 0.6], [now - 8 * 86400, 0.7], [now - 86400, 0.8]] } },
    } satisfies PricesLayer);
    await runPrices(deps, R);
    expect((await layerOf(deps))!.window).toEqual({
      'm7g.large': { 'us-east-1a': [[now - 8 * 86400, 0.7], [now - 86400, 0.8], [now - 60, 0.9]] },
    });
  });
  it('asks from the time of the last collection when that is more than an hour ago', async () => {
    const now = 1797724900;
    const asked: Date[] = [];
    const deps = fakeDeps({
      now,
      ec2: {
        async *spotPriceHistory(_region, args) {
          asked.push(args.startTime);
          yield [];
        },
      },
    });
    await seedEmptyCatalog(deps);
    await writeJsonGz(deps.objects, pricesLayerKey(R), { region: R, updatedAt: now - 3 * 3600, latest: {}, window: {} } satisfies PricesLayer);
    await runPrices(deps, R);
    // the run above wrote the layer with the current time: the next one asks for the last hour again
    deps.clock.now = now + 600;
    await runPrices(deps, R);
    expect(asked.map((d) => d.getTime() / 1000)).toEqual([now - 3 * 3600, now + 600 - 3600]);
  });
  it('never asks for more than the 90 days the price history keeps', async () => {
    const now = 1797724900;
    let asked: Date | undefined;
    const deps = fakeDeps({
      now,
      ec2: {
        async *spotPriceHistory(_region, args) {
          asked = args.startTime;
          yield [];
        },
      },
    });
    await seedEmptyCatalog(deps);
    await writeJsonGz(deps.objects, pricesLayerKey(R), { region: R, updatedAt: now - 200 * 86400, latest: {} } satisfies PricesLayer);
    await runPrices(deps, R);
    expect(asked!.getTime() / 1000).toBe(now - 90 * 86400);
  });
  it('appends only what is newer on a second run and still updates updatedAt', async () => {
    const records = [rec('m7g.large', 'us-east-1a', 1000, 0.5)];
    const deps = fakeDeps({ now: 2000, ec2: pages(records) });
    await seedEmptyCatalog(deps);
    await runPrices(deps, R);
    deps.clock.now = 2600;
    expect(await runPrices(deps, R)).toEqual({ count: 0 });
    expect((await layerOf(deps))!.updatedAt).toBe(2600);
    const pk = priceSeriesPk(R, 'm7g.large', 'us-east-1a');
    expect((await deps.table.queryDays(pk, '1970-01-01', '1970-01-01'))[0]!.points).toEqual([[1000, 0.5]]);
  });
  it('stores a type that the catalog does not know yet', async () => {
    const deps = fakeDeps({ now: 2000, ec2: pages([rec('zz9.large', 'us-east-1a', 1000, 0.1)]) });
    await seedEmptyCatalog(deps);
    await runPrices(deps, R);
    expect((await layerOf(deps))!.latest['zz9.large']).toEqual({ 'us-east-1a': [1000, 0.1] });
    expect((await deps.table.queryDays(priceSeriesPk(R, 'zz9.large', 'us-east-1a'), '1970-01-01', '1970-01-01')).length).toBe(1);
  });
  it('writes nothing when the EC2 call fails part way through', async () => {
    const deps = fakeDeps({
      now: 2000,
      ec2: {
        async *spotPriceHistory() {
          yield [rec('m7g.large', 'us-east-1a', 1000, 0.5)];
          throw new Error('RequestLimitExceeded');
        },
      },
    });
    const previous: PricesLayer = { region: R, updatedAt: 500, latest: { 'm7g.large': { 'us-east-1a': [400, 0.4] } } };
    await writeJsonGz(deps.objects, pricesLayerKey(R), previous);
    await expect(runPrices(deps, R)).rejects.toThrow('RequestLimitExceeded');
    expect(await layerOf(deps)).toEqual(previous);
    expect(await deps.table.queryDays(priceSeriesPk(R, 'm7g.large', 'us-east-1a'), '1970-01-01', '2100-01-01')).toEqual([]);
  });
});
