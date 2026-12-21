import { describe, expect, it } from 'vitest';
import { MemoryTableStore, SK_EXPLAIN, explainHistorySk, forecastPk } from '@spot-monitor/store';
import { explanationHistory, readExplanation, writeExplanation } from './records.js';

const T = 1_800_000_000;
const one = (madeAt: number, az: string) => ({
  madeAt, basedOn: madeAt - 600, recommendedAz: az, confidence: 'medium' as const,
  summary: { ko: '추정 요약', en: 'Estimated summary' },
  rationale: { ko: '추정 근거', en: 'Estimated grounds' },
  lowestNowAz: 'us-east-1b',
});

describe('explanation records', () => {
  it('has no explanation before the first one', async () => {
    const table = new MemoryTableStore();
    expect(await readExplanation(table, 'us-east-1', 'g6e.xlarge')).toBeNull();
    expect(await explanationHistory(table, 'us-east-1', 'g6e.xlarge')).toEqual([]);
  });
  it('stores the newest one and one item per explanation, both expiring after 90 days', async () => {
    const table = new MemoryTableStore();
    await writeExplanation(table, 'us-east-1', 'g6e.xlarge', one(T, 'us-east-1a'));
    await writeExplanation(table, 'us-east-1', 'g6e.xlarge', one(T + 86_400, 'us-east-1c'));
    const pk = forecastPk('us-east-1', 'g6e.xlarge');
    const { lowestNowAz: _drop, ...newest } = one(T + 86_400, 'us-east-1c');
    expect(await readExplanation(table, 'us-east-1', 'g6e.xlarge')).toEqual(newest);
    expect(await table.getItem(pk, SK_EXPLAIN)).toEqual({ ...one(T + 86_400, 'us-east-1c'), ttl: T + 86_400 + 90 * 86_400 });
    expect(await table.getItem(pk, explainHistorySk(T))).toEqual({ ...one(T, 'us-east-1a'), ttl: T + 90 * 86_400 });
    expect(await explanationHistory(table, 'us-east-1', 'g6e.xlarge')).toEqual([one(T, 'us-east-1a'), one(T + 86_400, 'us-east-1c')]);
  });
  it('keeps the pairs apart', async () => {
    const table = new MemoryTableStore();
    await writeExplanation(table, 'us-east-1', 'g6e.xlarge', one(T, 'us-east-1a'));
    expect(await readExplanation(table, 'us-west-2', 'g6e.xlarge')).toBeNull();
    expect(await readExplanation(table, 'us-east-1', 'g6.xlarge')).toBeNull();
  });
  it('reads an item that is not an explanation as none', async () => {
    const table = new MemoryTableStore();
    const pk = forecastPk('us-east-1', 'g6e.xlarge');
    await table.putItem(pk, SK_EXPLAIN, { madeAt: T, summary: 'x' });
    await table.putItem(pk, explainHistorySk(T), { madeAt: T });
    expect(await readExplanation(table, 'us-east-1', 'g6e.xlarge')).toBeNull();
    expect(await explanationHistory(table, 'us-east-1', 'g6e.xlarge')).toEqual([]);
  });
});
