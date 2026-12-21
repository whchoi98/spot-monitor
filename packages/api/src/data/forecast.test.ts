import { writeExplanation } from '@spot-monitor/forecast';
import { PATH_STEPS, REGION_SCORE_KEY, dayKey } from '@spot-monitor/shared';
import { scoreSeriesPk } from '@spot-monitor/store';
import { describe, expect, it, vi } from 'vitest';
import { ELSEWHERE, G, GENERAL, GPU, NOTHING, NO_SCORE, R, forecastStores, regionForecast } from '../testing/forecast.js';
import { createForecastData } from './forecast.js';

async function setup(o: Parameters<typeof forecastStores>[0] = {}) {
  const stores = await forecastStores(o);
  return { ...stores, data: createForecastData({ cache: stores.cache, table: stores.table, now: () => stores.clock.now }) };
}
const explanation = {
  madeAt: G + 60, basedOn: G, recommendedAz: 'ap-northeast-2c', confidence: 'low' as const,
  summary: { ko: '추정입니다.', en: 'An estimate.' }, rationale: { ko: '추정의 근거입니다.', en: 'The grounds of the estimate.' },
};
const numbers = (value: unknown, out: number[] = []): number[] => {
  if (typeof value === 'number') out.push(value);
  else if (value && typeof value === 'object') for (const v of Object.values(value)) numbers(v, out);
  return out;
};
const DAY = 86_400;

describe('readForecast', () => {
  it('turns the stored series of every AZ into two horizons and nine path points, by AZ name, with the lowest AZ', async () => {
    const { data } = await setup();
    const s = await data.readForecast(GPU, R);
    expect(s).toMatchObject({ type: GPU, region: R, model: 'chronos-3-base@test', generatedAt: G, explanation: null });
    expect(s?.price?.azs.map((a) => [a.az, a.azId, a.last, a.horizons.length, a.path.length])).toEqual([
      ['ap-northeast-2a', 'apne2-az1', 1.2, 2, PATH_STEPS.length], ['ap-northeast-2c', 'apne2-az3', 1, 2, PATH_STEPS.length],
    ]);
    expect(s?.price?.azs[1]?.horizons.map((h) => [h.horizon, h.targetAt, h.mid])).toEqual([['24h', G + DAY, 1.02], ['7d', G + 7 * DAY, 1.08]]);
    expect(s?.price?.lowestAz).toBe('ap-northeast-2c');
  });
  it('finds the score forecast by the score configuration of the type, and says why there is none', async () => {
    const { data } = await setup();
    const gpu = await data.readForecast(GPU, R);
    expect(gpu?.score).toMatchObject({ configId: `t:${GPU}`, kind: 'type', last: 7, historyDays: 20 });
    expect(gpu?.scoreMissing).toBeNull();
    const general = await data.readForecast(GENERAL, R);
    expect([general?.score, general?.scoreMissing]).toEqual([null, 'short']);
    expect(general?.price?.skipped).toEqual([{ az: 'ap-northeast-2c', reason: 'short' }]);
    const none = await data.readForecast(NO_SCORE, R);
    expect([none?.score, none?.scoreMissing, none?.accuracy.score]).toEqual([null, 'no-config', []]);
  });
  it('names a family configuration as one', async () => {
    const { data } = await setup({ forecast: regionForecast({ scores: { 'f:m7g': { last: 8, avg7: 8, days: 15, q: PATH_STEPS.map(() => [7, 8, 9]) } }, skipped: {} }) });
    expect((await data.readForecast(GENERAL, R))?.score).toMatchObject({ configId: 'f:m7g', kind: 'family' });
  });
  it('gives a type whose values were carried over the forecast time of those values', async () => {
    const { data } = await setup();
    const s = await data.readForecast(GENERAL, R);
    expect(s?.generatedAt).toBe(G - 3600);
    expect(s?.price?.azs[0]?.horizons[0]?.targetAt).toBe(G - 3600 + DAY);
  });
  it('adds the stored explanation, and reads it once in 60 seconds', async () => {
    const { data, table, clock } = await setup();
    await writeExplanation(table, R, GPU, { ...explanation, lowestNowAz: 'ap-northeast-2c' });
    const getItem = vi.spyOn(table, 'getItem');
    expect((await data.readForecast(GPU, R))?.explanation).toEqual(explanation);
    clock.now += 59;
    await data.readForecast(GPU, R);
    expect(getItem).toHaveBeenCalledTimes(1);
    clock.now += 2;
    await data.readForecast(GPU, R);
    expect(getItem).toHaveBeenCalledTimes(2);
  });
  it('shows an explanation that was just made without reading the table again', async () => {
    const { data, table } = await setup();
    await data.readForecast(GPU, R);
    const getItem = vi.spyOn(table, 'getItem');
    data.noteExplanation(GPU, R, explanation);
    expect((await data.readForecast(GPU, R))?.explanation).toEqual(explanation);
    expect(getItem).not.toHaveBeenCalled();
  });
  it('reads the errors of the series itself with 20 samples or more, else those of its group, and none without samples', async () => {
    const { data } = await setup();
    const gpu = await data.readForecast(GPU, R);
    expect(gpu?.accuracy.price.map((a) => [a.horizon, a.scope, a.n])).toEqual([['24h', 'own', 20], ['7d', 'group', 800]]);
    expect(gpu?.accuracy.score.map((a) => [a.horizon, a.scope, a.n])).toEqual([['24h', 'group', 100]]);
    expect((await data.readForecast(GENERAL, R))?.accuracy.price.map((a) => [a.horizon, a.scope, a.n])).toEqual([['24h', 'group', 5000]]);
    const bare = await setup({ accuracy: null });
    expect((await bare.data.readForecast(GPU, R))?.accuracy).toEqual({ price: [], score: [] });
  });
  it('has nothing for a Region without an object, an unknown type, a type the Region does not offer and a pair with neither forecast, and reads no table for them', async () => {
    const { data, table } = await setup();
    const getItem = vi.spyOn(table, 'getItem');
    expect(await data.readForecast(GPU, 'us-east-1')).toBeNull();
    expect(await data.readForecast('zz.large', R)).toBeNull();
    expect(await data.readForecast(ELSEWHERE, R)).toBeNull();
    expect(await data.readForecast(NOTHING, R)).toBeNull();
    expect(await data.readForecast('constructor', R)).toBeNull();
    expect(getItem).not.toHaveBeenCalled();
    const empty = await setup({ forecast: null });
    expect(await empty.data.readForecast(GPU, R)).toBeNull();
  });
  it('holds only finite numbers, so its JSON has no NaN and no number that became null', async () => {
    const { data } = await setup();
    for (const type of [GPU, GENERAL, NO_SCORE]) {
      const s = await data.readForecast(type, R);
      expect(numbers(s).length).toBeGreaterThan(40);
      expect(numbers(s).every(Number.isFinite)).toBe(true);
      expect(JSON.parse(JSON.stringify(s))).toEqual(s);
      expect(JSON.stringify(s)).not.toContain('NaN');
    }
  });
});

describe('readProfile', () => {
  const pk = scoreSeriesPk(R, `t:${GPU}`, REGION_SCORE_KEY);
  it('averages the score of the configuration by weekday and hour once it has 14 days of history', async () => {
    const { data, table } = await setup();
    await table.putDays([{ pk, day: dayKey(G - 15 * DAY), points: [[G - 15 * DAY, 7]] }, { pk, day: dayKey(G - DAY), points: [[G - DAY, 9]] }]);
    const profile = await data.readProfile(GPU, R);
    expect(profile?.days).toBe(15);
    expect(profile?.cells).toHaveLength(168);
    // the weekday of the last day has three samples (7, 7, 9), every other cell two (7, 7)
    expect(new Set(profile?.cells)).toEqual(new Set([7, 7.67]));
  });
  it('has no cells under 14 days and says how many days there are', async () => {
    const { data, table } = await setup();
    await table.putDays([{ pk, day: dayKey(G - 13 * DAY), points: [[G - 13 * DAY, 7]] }]);
    expect(await data.readProfile(GPU, R)).toEqual({ days: 13, cells: null });
  });
  it('reads the series once in ten minutes, and nothing for a type without a score configuration or a forecast', async () => {
    const { data, table, clock } = await setup();
    const queryDays = vi.spyOn(table, 'queryDays');
    expect(await data.readProfile(NO_SCORE, R)).toBeNull();
    expect(await data.readProfile(NOTHING, R)).toBeNull();
    expect(await data.readProfile(GPU, 'us-east-1')).toBeNull();
    expect(queryDays).not.toHaveBeenCalled();
    expect(await data.readProfile(GPU, R)).toEqual({ days: 0, cells: null });
    clock.now += 599;
    await data.readProfile(GPU, R);
    expect(queryDays).toHaveBeenCalledTimes(1);
    clock.now += 2;
    await data.readProfile(GPU, R);
    expect(queryDays).toHaveBeenCalledTimes(2);
  });
});
