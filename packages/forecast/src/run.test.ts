import { describe, expect, it } from 'vitest';
import { MemoryTableStore, PK_FORECAST_USE, SK_EXPLAIN, explainHistorySk, forecastDaySk, forecastPk } from '@spot-monitor/store';
import type { ExplainResult, Explainer } from './explain.js';
import { buildExplainInput } from './input.js';
import { SPEC, summaryOf } from './testing/fixtures.js';
import { createLimits } from './limits.js';
import { explanationHistory, readExplanation, writeExplanation } from './records.js';
import { runExplain } from './run.js';

const T0 = Date.UTC(2026, 11, 21, 10, 15, 0) / 1000;
const DAY = '2026-12-21';
const NAMES = ['ap-northeast-2a', 'ap-northeast-2b', 'ap-northeast-2c', 'ap-northeast-2d'];
const INPUT = buildExplainInput({ summary: summaryOf(NAMES), spec: SPEC, onDemand: 1.2021, interruption: 1, stats: {} });
const VALUE = {
  recommendedAz: 'ap-northeast-2a', confidence: 'medium' as const,
  summary: { ko: '추정 요약', en: 'Estimated summary' }, rationale: { ko: '추정 근거', en: 'Estimated grounds' },
};
const OK: ExplainResult = { ok: true, value: VALUE, usage: { input: 2000, output: 500 } };

function setup(o: { perDay?: number; perVisitorHour?: number; result?: ExplainResult | (() => Promise<ExplainResult>) } = {}) {
  const table = new MemoryTableStore();
  const clock = { now: T0 };
  const limits = createLimits({ table, now: () => clock.now, perDay: o.perDay ?? 300, perVisitorHour: o.perVisitorHour ?? 10 });
  const calls: unknown[] = [];
  const explainer: Explainer = {
    async explain(input) {
      calls.push(input);
      const r = o.result ?? OK;
      return typeof r === 'function' ? r() : r;
    },
  };
  const deps = { table, explainer, limits, now: () => clock.now, cacheSec: 12 * 3600 };
  let inputs = 0;
  const req = (over: object = {}) => ({
    type: 'g6.xlarge', region: 'ap-northeast-2', visitor: 'a' as string | null, basedOn: T0 - 900, lowestNowAz: 'ap-northeast-2b',
    input: async () => { inputs += 1; return INPUT; },
    ...over,
  });
  const dayCount = async (): Promise<number> => (await table.getItem<{ n: number }>(PK_FORECAST_USE, forecastDaySk(DAY)))?.n ?? 0;
  return { table, clock, limits, calls, deps, req, dayCount, inputs: () => inputs };
}
const stored = (madeAt: number) => ({ madeAt, basedOn: madeAt - 900, ...VALUE, recommendedAz: 'ap-northeast-2c', lowestNowAz: 'ap-northeast-2c' });
const explanationOf = (s: ReturnType<typeof stored>) => { const { lowestNowAz: _drop, ...e } = s; return e; };

describe('runExplain', () => {
  it('makes an explanation and stores it as the newest and in the history', async () => {
    const s = setup();
    const out = await runExplain(s.deps, s.req());
    const explanation = { madeAt: T0, basedOn: T0 - 900, ...VALUE };
    expect(out).toEqual({ explanation, made: true, refused: null, usage: { input: 2000, output: 500 } });
    expect(s.calls).toEqual([INPUT]);
    expect(await s.dayCount()).toBe(1);
    expect(await readExplanation(s.table, 'ap-northeast-2', 'g6.xlarge')).toEqual(explanation);
    const pk = forecastPk('ap-northeast-2', 'g6.xlarge');
    expect(await s.table.getItem(pk, SK_EXPLAIN)).toMatchObject({ basedOn: T0 - 900, lowestNowAz: 'ap-northeast-2b', ttl: T0 + 90 * 86_400 });
    expect(await s.table.getItem(pk, explainHistorySk(T0))).toMatchObject({ basedOn: T0 - 900, lowestNowAz: 'ap-northeast-2b', recommendedAz: 'ap-northeast-2a' });
    expect(await explanationHistory(s.table, 'ap-northeast-2', 'g6.xlarge')).toHaveLength(1);
  });
  it('returns an explanation made within the cache time without reserving or calling', async () => {
    const s = setup();
    await writeExplanation(s.table, 'ap-northeast-2', 'g6.xlarge', stored(T0 - 12 * 3600 + 1));
    const out = await runExplain(s.deps, s.req());
    expect(out).toEqual({ explanation: explanationOf(stored(T0 - 12 * 3600 + 1)), made: false, refused: null });
    expect(s.calls).toHaveLength(0);
    expect(s.inputs()).toBe(0);
    expect(await s.dayCount()).toBe(0);
    expect(await s.limits.visitorLeft('a')).toBe(10);
  });
  it('makes a new one when the stored one is as old as the cache time', async () => {
    const s = setup();
    await writeExplanation(s.table, 'ap-northeast-2', 'g6.xlarge', stored(T0 - 12 * 3600));
    const out = await runExplain(s.deps, s.req());
    expect(out.made).toBe(true);
    expect(out.explanation?.madeAt).toBe(T0);
    expect(s.calls).toHaveLength(1);
    expect(await explanationHistory(s.table, 'ap-northeast-2', 'g6.xlarge')).toHaveLength(2);
  });
  it('refuses at the daily limit and returns what is stored', async () => {
    const s = setup({ perDay: 1 });
    await s.limits.reserve('other');
    expect(await runExplain(s.deps, s.req())).toEqual({ explanation: null, made: false, refused: 'limit-day' });
    await writeExplanation(s.table, 'ap-northeast-2', 'g6.xlarge', stored(T0 - 20 * 3600));
    expect(await runExplain(s.deps, s.req())).toEqual({ explanation: explanationOf(stored(T0 - 20 * 3600)), made: false, refused: 'limit-day' });
    expect(s.calls).toHaveLength(0);
    expect(s.inputs()).toBe(0);
    expect(await s.dayCount()).toBe(1);
  });
  it('refuses at the limit of the visitor', async () => {
    const s = setup({ perVisitorHour: 1 });
    await s.limits.reserve('a');
    expect(await runExplain(s.deps, s.req())).toEqual({ explanation: null, made: false, refused: 'limit-visitor' });
    expect(s.calls).toHaveLength(0);
    expect((await runExplain(s.deps, s.req({ visitor: null }))).made).toBe(true);
  });
  it('keeps the count of a failed call that was billed and stores nothing', async () => {
    const s = setup({ result: { ok: false, reason: 'digits', billed: true } });
    await writeExplanation(s.table, 'ap-northeast-2', 'g6.xlarge', stored(T0 - 20 * 3600));
    const out = await runExplain(s.deps, s.req());
    expect(out).toEqual({ explanation: explanationOf(stored(T0 - 20 * 3600)), made: false, refused: 'failed', failure: 'digits', billed: true });
    expect(await s.dayCount()).toBe(1);
    expect(await s.limits.visitorLeft('a')).toBe(9);
    expect(await explanationHistory(s.table, 'ap-northeast-2', 'g6.xlarge')).toHaveLength(1);
    expect((await readExplanation(s.table, 'ap-northeast-2', 'g6.xlarge'))?.madeAt).toBe(T0 - 20 * 3600);
  });
  it('gives the count back after a failed call that was not billed', async () => {
    const s = setup({ result: { ok: false, reason: 'api', billed: false } });
    const out = await runExplain(s.deps, s.req());
    expect(out).toEqual({ explanation: null, made: false, refused: 'failed', failure: 'api', billed: false });
    expect(await s.dayCount()).toBe(0);
    expect(await s.limits.visitorLeft('a')).toBe(10);
  });
  it('gives the count back and fails when the input cannot be built', async () => {
    const s = setup();
    await expect(runExplain(s.deps, s.req({ input: async () => { throw new Error('no history'); } }))).rejects.toThrow('no history');
    expect(s.calls).toHaveLength(0);
    expect(await s.dayCount()).toBe(0);
    expect((await runExplain(s.deps, s.req())).made).toBe(true);
  });
  it('makes one call for three requests of the same pair at once', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const s = setup({ result: async () => { await gate; return OK; } });
    const three = [runExplain(s.deps, s.req()), runExplain(s.deps, s.req({ visitor: 'b' })), runExplain(s.deps, s.req({ visitor: 'c' }))];
    const other = runExplain(s.deps, s.req({ type: 'g6e.xlarge' }));
    await new Promise((r) => setTimeout(r, 10));
    release();
    const outs = await Promise.all(three);
    await other;
    expect(s.calls).toHaveLength(2);
    expect(outs.every((o) => o.made && o.explanation?.madeAt === T0)).toBe(true);
    expect(await s.dayCount()).toBe(2);
    expect(await s.limits.visitorLeft('b')).toBe(10);
    expect(await explanationHistory(s.table, 'ap-northeast-2', 'g6.xlarge')).toHaveLength(1);
    // the shared call is over: the next request reads the cache
    expect(await runExplain(s.deps, s.req())).toMatchObject({ made: false, refused: null });
    expect(s.calls).toHaveLength(2);
  });
});
