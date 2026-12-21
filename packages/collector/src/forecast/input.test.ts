import { describe, expect, it } from 'vitest';
import type { RegionSnapshot, TypeStatus } from '@spot-monitor/shared';
import { MemoryTableStore, priceSeriesPk } from '@spot-monitor/store';
import { priceSeriesId, priceTargets, readPoints, scoreSeriesId, scoreTargets } from './input.js';

const az = (name: string, spot: number | null) => ({ az: name, azId: `${name}-id`, spot, spotAt: spot === null ? null : 1, score: null, scoreAt: null });
const type = (name: string, od: number | null, azs: ReturnType<typeof az>[]): TypeStatus => ({ type: name, od, interruption: null, scoreConfigId: null, azs });
const snapshot: RegionSnapshot = {
  region: 'ap-northeast-2', builtAt: 1, pricesAt: 1, scoresAt: 1, advisorAt: null, catalogAt: 1,
  scoreConfigs: {
    't:g6.xlarge': { kind: 'type', types: ['g6.xlarge'], state: 'active', reason: null },
    'f:m7g': { kind: 'family', types: ['m7g.large', 'm7g.xlarge', 'm7g.2xlarge'], state: 'pending', reason: null },
  },
  types: [
    type('m7g.large', 0.1, [az('ap-northeast-2c', 0.03), az('ap-northeast-2a', 0.04), az('ap-northeast-2b', null)]),
    type('g6.xlarge', null, [az('ap-northeast-2a', 0.4)]),
    type('c6g.large', 0.08, [az('ap-northeast-2a', null)]),
  ],
};

describe('series ids', () => {
  it('names a price series by region, type and AZ and a score series by region and configuration', () => {
    expect(priceSeriesId('us-east-1', 'g6e.xlarge', 'us-east-1a')).toBe('p|us-east-1|g6e.xlarge|us-east-1a');
    expect(scoreSeriesId('us-east-1', 'f:m7g')).toBe('s|us-east-1|f:m7g');
  });
});

describe('priceTargets, scoreTargets', () => {
  it('lists the AZs that have a Spot price, by type and then AZ name', () => {
    expect(priceTargets(snapshot)).toEqual([
      { type: 'g6.xlarge', az: 'ap-northeast-2a', azId: 'ap-northeast-2a-id', od: null },
      { type: 'm7g.large', az: 'ap-northeast-2a', azId: 'ap-northeast-2a-id', od: 0.1 },
      { type: 'm7g.large', az: 'ap-northeast-2c', azId: 'ap-northeast-2c-id', od: 0.1 },
    ]);
  });
  it('lists one target per score configuration, by its id', () => {
    expect(scoreTargets(snapshot)).toEqual([{ configId: 'f:m7g', kind: 'family' }, { configId: 't:g6.xlarge', kind: 'type' }]);
  });
});

describe('readPoints', () => {
  const asOf = Date.UTC(2026, 11, 21, 5) / 1000;
  const pk = priceSeriesPk('ap-northeast-2', 'g6.xlarge', 'ap-northeast-2a');
  it('reads from the day 90 days before to the day of the time and joins the points in time order', async () => {
    const table = new MemoryTableStore();
    const asked: Array<[string, string, string]> = [];
    const query = table.queryDays.bind(table);
    table.queryDays = async (p, from, to) => {
      asked.push([p, from, to]);
      return query(p, from, to);
    };
    await table.putDays([
      { pk, day: '2026-12-20', points: [[asOf - 86_400 + 30, 0.42], [asOf - 86_400, 0.41]] },
      { pk, day: '2026-09-22', points: [[Date.UTC(2026, 8, 22, 1) / 1000, 0.39]] },
      { pk, day: '2026-09-21', points: [[Date.UTC(2026, 8, 21, 1) / 1000, 0.38]] },
      { pk, day: '2026-12-21', points: [[asOf - 3600, 0.43], [asOf - 3600, 0.43]] },
    ]);
    expect(await readPoints(table, pk, asOf)).toEqual([
      [Date.UTC(2026, 8, 22, 1) / 1000, 0.39], [asOf - 86_400, 0.41], [asOf - 86_400 + 30, 0.42], [asOf - 3600, 0.43],
    ]);
    expect(asked).toEqual([[pk, '2026-09-22', '2026-12-21']]);
  });
  it('gives no points for a series the table does not have', async () => {
    expect(await readPoints(new MemoryTableStore(), pk, asOf)).toEqual([]);
  });
});
