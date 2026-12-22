import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixedExplainer, writeExplanation } from '@spot-monitor/forecast';
import type { ExplainInput, ExplainResult, Explainer, StoredExplanation } from '@spot-monitor/forecast';
import { REGION_SCORE_KEY, dayKey, priceSeriesId } from '@spot-monitor/shared';
import type { ExplainResponse, ForecastResponse, RegionForecast, RegionSnapshot, StatusResponse } from '@spot-monitor/shared';
import { PK_COLLECT, PK_FORECAST_USE, SK_EXPLAIN, forecastDaySk, forecastPk, priceSeriesPk, scoreSeriesPk, snapshotKey, writeJsonGz } from '@spot-monitor/store';
import { describe, expect, it, vi } from 'vitest';
import { buildApp } from '../app.js';
import { fakeModel } from '../chat/fakeModel.js';
import type { FakeModel } from '../chat/fakeModel.js';
import type { Config } from '../config.js';
import { createVisitorPass } from '../data/visitorPass.js';
import { G, GENERAL, GPU, NOTHING, NOW, NO_SCORE, R, TODAY, config, forecastStores, regionForecast } from '../testing/forecast.js';

const KEY = Buffer.alloc(32, 5);
const VISITOR = 'a'.repeat(32);
const OTHER = 'b'.repeat(32);
const DAY = 86_400;
const PAIR = { type: GPU, region: R };
const ADDRESS = '198.51.100.7';
const QUERY = `?type=${GPU}&region=${R}`;
/** an explanation older than the 12 hours one is kept for */
const old = {
  madeAt: G - 13 * 3600, basedOn: G - 14 * 3600, recommendedAz: 'ap-northeast-2a', confidence: 'low' as const,
  summary: { ko: '이전 추정입니다.', en: 'An earlier estimate.' }, rationale: { ko: '이전 추정의 근거입니다.', en: 'The grounds of the earlier estimate.' },
};

async function setup(o: { limits?: Partial<Config['forecast']>; explain?: Explainer['explain']; forecast?: RegionForecast; dataDir?: string; noExplainer?: boolean; chatModel?: FakeModel } = {}) {
  const stores = await forecastStores(o.forecast ? { forecast: o.forecast } : {});
  const explain = vi.fn(o.explain ?? fixedExplainer().explain);
  const app = await buildApp({
    config: config({ forecast: { ...config().forecast, ...o.limits }, dataDir: o.dataDir ?? null }),
    objects: stores.objects, table: stores.table, cookieKey: KEY, now: () => stores.clock.now, cache: stores.cache,
    ...(o.noExplainer ? {} : { explainer: { explain } }),
    ...(o.chatModel ? { chatModel: o.chatModel } : {}),
  });
  const passes = createVisitorPass({ key: KEY, now: () => stores.clock.now });
  const used = async (): Promise<number> => (await stores.table.getItem<{ n?: number }>(PK_FORECAST_USE, forecastDaySk(TODAY)))?.n ?? 0;
  return { ...stores, app, explain, used, passOf: (visitor: string) => passes.issue(visitor).pass };
}
type App = Awaited<ReturnType<typeof setup>>['app'];
const get = (app: App, query: string) => app.inject({ method: 'GET', url: `/api/forecast${query}` });
const ask = (app: App, body: unknown, headers: Record<string, string>) =>
  app.inject({ method: 'POST', url: '/api/forecast/explain', headers: { 'content-type': 'application/json', ...headers }, payload: typeof body === 'string' ? body : JSON.stringify(body) });
/** The headers of a request of this app's own page, with the pass of a visitor. */
const own = (pass?: string): Record<string, string> => ({ 'x-spot-monitor': '1', 'sec-fetch-site': 'same-origin', ...(pass === undefined ? {} : { 'x-visitor-pass': pass }) });

describe('GET /api/forecast', () => {
  it('answers anyone with the forecast and the use of the day, and lets nobody keep a copy', async () => {
    const { app } = await setup();
    const res = await get(app, QUERY);
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const body = res.json<ForecastResponse>();
    expect(body.usage).toEqual({ day: TODAY, used: 0, limit: 300 });
    expect(body.forecast).toMatchObject({ type: GPU, region: R, generatedAt: G, explanation: null, scoreMissing: null });
    expect(body.forecast?.price?.azs.map((a) => a.az)).toEqual(['ap-northeast-2a', 'ap-northeast-2c']);
    expect(body.profile).toEqual({ days: 0, cells: null });
  });
  it('refuses a question that is not one type and one of the four Regions, and reads nothing for it', async () => {
    const { app, table } = await setup();
    const getItem = vi.spyOn(table, 'getItem');
    for (const query of [`?type=../x&region=${R}`, `?type=${GPU}&region=zz`, `?type=${GPU}`, `?region=${R}`, `${QUERY}&days=3`, `?type=${'a'.repeat(70)}.large&region=${R}`, '']) {
      const res = await get(app, query);
      expect([query, res.statusCode, res.json()]).toEqual([query, 400, { error: 'bad-request' }]);
    }
    expect(getItem).not.toHaveBeenCalled();
  });
  it('answers a pair without a forecast with null and the use of the day', async () => {
    const { app } = await setup();
    for (const type of [NOTHING, 'zz.large']) {
      const res = await get(app, `?type=${type}&region=${R}`);
      expect(res.statusCode).toBe(200);
      expect(res.json<ForecastResponse>()).toEqual({ forecast: null, usage: { day: TODAY, used: 0, limit: 300 }, profile: null, explainCacheSec: 43_200 });
    }
    expect((await get(app, `?type=${GPU}&region=us-east-1`)).json<ForecastResponse>().forecast).toBeNull();
  });
  it('names the time a stored explanation is answered as it is, which the screen offers a new run after', async () => {
    expect((await get((await setup()).app, QUERY)).json<ForecastResponse>().explainCacheSec).toBe(12 * 3600);
    expect((await get((await setup({ limits: { cacheSec: 6 * 3600 } })).app, QUERY)).json<ForecastResponse>().explainCacheSec).toBe(6 * 3600);
  });
  it('adds the weekly score profile from 14 days of history on, and the number of days before that', async () => {
    const full = await setup();
    const pk = scoreSeriesPk(R, `t:${GPU}`, REGION_SCORE_KEY);
    await full.table.putDays([{ pk, day: dayKey(G - 14 * DAY), points: [[G - 14 * DAY, 7]] }]);
    const profile = (await get(full.app, QUERY)).json<ForecastResponse>().profile;
    expect(profile?.days).toBe(14);
    expect(profile?.cells).toHaveLength(168);
    const short = await setup();
    await short.table.putDays([{ pk, day: dayKey(G - 13 * DAY), points: [[G - 13 * DAY, 7]] }]);
    expect((await get(short.app, QUERY)).json<ForecastResponse>().profile).toEqual({ days: 13, cells: null });
    expect((await get(short.app, `?type=${NO_SCORE}&region=${R}`)).json<ForecastResponse>().profile).toBeNull();
  });
  it('reads the table once for a pair in 60 seconds', async () => {
    const { app, table, clock } = await setup();
    const getItem = vi.spyOn(table, 'getItem');
    const queryDays = vi.spyOn(table, 'queryDays');
    const reads = (): number[] => [getItem.mock.calls.length, queryDays.mock.calls.length];
    await get(app, QUERY);
    // the explanation of the pair and the use of the day; the score history of the configuration
    expect(reads()).toEqual([2, 1]);
    clock.now += 59;
    await get(app, QUERY);
    await get(app, QUERY);
    expect(reads()).toEqual([2, 1]);
    clock.now += 2;
    await get(app, QUERY);
    expect(reads()).toEqual([4, 1]);
  });
});

describe('POST /api/forecast/explain', () => {
  it('writes an explanation once for a valid pass, and gives the stored one to the next request', async () => {
    const { app, explain, used, passOf } = await setup();
    const pass = passOf(VISITOR);
    // a screen asked a moment before: the server holds "no explanation" and "0 used" for a minute
    expect((await get(app, QUERY)).json<ForecastResponse>()).toMatchObject({ usage: { used: 0 }, forecast: { explanation: null } });
    const res = await ask(app, PAIR, own(pass));
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const body = res.json<ExplainResponse>();
    expect(body).toMatchObject({ made: true, refused: null, visitorLeft: 9, usage: { day: TODAY, used: 1, limit: 300 } });
    expect(body.forecast).toMatchObject({ type: GPU, explanation: { recommendedAz: 'ap-northeast-2c', basedOn: G, madeAt: NOW } });
    expect(explain).toHaveBeenCalledTimes(1);

    const again = (await ask(app, PAIR, own(pass))).json<ExplainResponse>();
    expect(again).toMatchObject({ made: false, refused: null, visitorLeft: 9, usage: { used: 1 } });
    expect(again.forecast?.explanation).toEqual(body.forecast?.explanation);
    expect(explain).toHaveBeenCalledTimes(1);
    expect(await used()).toBe(1);
    // a screen that asks next gets the explanation and the new use of the day at once
    expect((await get(app, QUERY)).json<ForecastResponse>()).toMatchObject({ usage: { used: 1 }, forecast: { explanation: { recommendedAz: 'ap-northeast-2c' } } });
  });
  it('gives the model the forecast with the On-Demand price of the catalog, and the lowest value of the forecast as the lowest AZ now', async () => {
    const { app, explain, table, passOf } = await setup();
    await ask(app, PAIR, own(passOf(VISITOR)));
    const input = explain.mock.calls[0]?.[0] as ExplainInput;
    expect(input).toMatchObject({ type: GPU, region: R, onDemand: 3, interruption: null, score: { last: 7 } });
    expect(input.azs.map((a) => [a.az, a.savingsPct, a.stats])).toEqual([['ap-northeast-2a', 60, null], ['ap-northeast-2c', 66.7, null]]);
    expect((await table.getItem<StoredExplanation>(forecastPk(R, GPU), SK_EXPLAIN))?.lowestNowAz).toBe('ap-northeast-2c');
  });
  it('reads the price, the interruption range and the lowest AZ now from the snapshot when it has the type, and the 90 days of each AZ from the table', async () => {
    const { app, explain, table, objects, cache, passOf } = await setup();
    const az = (name: string, azId: string, spot: number | null) => ({ az: name, azId, spot, spotAt: NOW - 100, score: null, scoreAt: null });
    const snapshot = {
      region: R, builtAt: NOW - 120, pricesAt: NOW - 120, scoresAt: null, advisorAt: null, catalogAt: NOW - 3600, scoreConfigs: {},
      types: [{ type: GPU, od: 3.2, interruption: 1, scoreConfigId: `t:${GPU}`, azs: [az('ap-northeast-2c', 'apne2-az3', 1), az('ap-northeast-2a', 'apne2-az1', 0.8), az('ap-northeast-2b', 'apne2-az2', null)] }],
    } as unknown as RegionSnapshot;
    await writeJsonGz(objects, snapshotKey(R), snapshot);
    await cache.refresh();
    await table.putDays([{ pk: priceSeriesPk(R, GPU, 'ap-northeast-2a'), day: dayKey(G - 3 * DAY), points: [[G - 3 * DAY, 1.6], [G - 3 * DAY + 600, 1.2]] }]);
    await ask(app, PAIR, own(passOf(VISITOR)));
    const input = explain.mock.calls[0]?.[0] as ExplainInput;
    expect(input.onDemand).toBe(3.2);
    expect(input.interruption).toEqual(expect.any(String));
    expect(input.azs.map((a) => [a.az, a.stats === null ? null : [a.stats.min90, a.stats.max90]])).toEqual([['ap-northeast-2a', [1.2, 1.6]], ['ap-northeast-2c', null]]);
    expect((await table.getItem<StoredExplanation>(forecastPk(R, GPU), SK_EXPLAIN))?.lowestNowAz).toBe('ap-northeast-2a');
  });
  it('refuses a visitor who used up the hour, with the stored explanation and without a call', async () => {
    const { app, explain, table, used, passOf } = await setup({ limits: { perVisitorHour: 1 } });
    await writeExplanation(table, R, GENERAL, { ...old, lowestNowAz: 'ap-northeast-2a' });
    const pass = passOf(VISITOR);
    expect((await ask(app, PAIR, own(pass))).json<ExplainResponse>()).toMatchObject({ made: true, visitorLeft: 0 });
    const body = (await ask(app, { type: GENERAL, region: R }, own(pass))).json<ExplainResponse>();
    expect(body).toMatchObject({ made: false, refused: 'limit-visitor', visitorLeft: 0, usage: { used: 1 } });
    expect(body.forecast?.explanation).toEqual(old);
    expect(explain).toHaveBeenCalledTimes(1);
    expect(await used()).toBe(1);
    // another visitor is not held back by it
    expect((await ask(app, { type: GENERAL, region: R }, own(passOf(OTHER)))).json<ExplainResponse>()).toMatchObject({ made: true, visitorLeft: 0, usage: { used: 2 } });
  });
  it('refuses everyone once the day is used up, with the stored explanation and without a call', async () => {
    const { app, explain, table, used, passOf } = await setup({ limits: { perDay: 1 } });
    await writeExplanation(table, R, GENERAL, { ...old, lowestNowAz: 'ap-northeast-2a' });
    expect((await ask(app, PAIR, own(passOf(VISITOR)))).json<ExplainResponse>()).toMatchObject({ made: true });
    const body = (await ask(app, { type: GENERAL, region: R }, own(passOf(OTHER)))).json<ExplainResponse>();
    expect(body).toMatchObject({ made: false, refused: 'limit-day', visitorLeft: 10, usage: { used: 1, limit: 1 } });
    // the limit of the site carries no scope
    expect(body).not.toHaveProperty('scope');
    expect(body.forecast?.explanation).toEqual(old);
    expect(explain).toHaveBeenCalledTimes(1);
    expect(await used()).toBe(1);
  });
  it('refuses an address that had its explanations of the UTC day made, whoever asks, without a call or a count', async () => {
    const { app, explain, table, used, passOf, clock } = await setup({ limits: { perAddressDay: 2 } });
    const add = vi.spyOn(table, 'addToItem');
    const from = (address: string, pass: string) => ({ ...own(pass), 'x-forwarded-for': `${address}, 10.0.0.1` });
    expect((await ask(app, PAIR, from(ADDRESS, passOf(VISITOR)))).json<ExplainResponse>()).toMatchObject({ made: true, refused: null });
    expect((await ask(app, { type: GENERAL, region: R }, from(ADDRESS, passOf(OTHER)))).json<ExplainResponse>()).toMatchObject({ made: true, refused: null });
    const writes = add.mock.calls.length;
    const body = (await ask(app, { type: NO_SCORE, region: R }, from(ADDRESS, passOf('c'.repeat(32))))).json<ExplainResponse>();
    // sent as limit-day with the scope beside it: a screen loaded before this limit existed has a sentence for limit-day only
    expect(body).toMatchObject({ made: false, refused: 'limit-day', scope: 'address', visitorLeft: 10, usage: { used: 2 }, forecast: { explanation: null } });
    expect(explain).toHaveBeenCalledTimes(2);
    expect(add.mock.calls.length).toBe(writes);
    expect(await used()).toBe(2);
    // an explanation that is stored is still answered: it asks no model
    const stored = (await ask(app, PAIR, from(ADDRESS, passOf('c'.repeat(32))))).json<ExplainResponse>();
    expect(stored).toMatchObject({ made: false, refused: null, forecast: { explanation: { recommendedAz: 'ap-northeast-2c' } } });
    // another address is not held back by it
    expect((await ask(app, { type: NO_SCORE, region: R }, from('203.0.113.9', passOf('c'.repeat(32))))).json<ExplainResponse>()).toMatchObject({ made: true, refused: null });
    expect(explain).toHaveBeenCalledTimes(3);
    // and the next UTC day starts the address at zero
    clock.now = G + DAY;
    expect((await ask(app, PAIR, from(ADDRESS, passOf(VISITOR)))).json<ExplainResponse>()).toMatchObject({ made: true, refused: null });
  });
  it('gives the address its place back when no call was paid for or another limit refused', async () => {
    const fixed = fixedExplainer();
    let calls = 0;
    const { app, passOf } = await setup({
      limits: { perAddressDay: 1, perVisitorHour: 1 },
      explain: async (input): Promise<ExplainResult> => (calls++ === 0 ? { ok: false, reason: 'timeout', billed: false } : fixed.explain(input)),
    });
    const from = (pass: string) => ({ ...own(pass), 'x-forwarded-for': `${ADDRESS}, 10.0.0.1` });
    // a call that was not paid for
    expect((await ask(app, PAIR, from(passOf(VISITOR)))).json<ExplainResponse>()).toMatchObject({ made: false, refused: 'failed', usage: { used: 0 } });
    expect((await ask(app, PAIR, from(passOf(VISITOR)))).json<ExplainResponse>()).toMatchObject({ made: true, refused: null });
    // the day of the address is looked at before the hour of the visitor
    expect((await ask(app, { type: GENERAL, region: R }, from(passOf(VISITOR)))).json<ExplainResponse>()).toMatchObject({ refused: 'limit-day', scope: 'address' });
    // a question the hour of the visitor refuses uses no place of the address
    const second = await setup({ limits: { perAddressDay: 2, perVisitorHour: 1 } });
    const pass = second.passOf(VISITOR);
    expect((await ask(second.app, PAIR, from(pass))).json<ExplainResponse>()).toMatchObject({ made: true });
    const hour = (await ask(second.app, { type: GENERAL, region: R }, from(pass))).json<ExplainResponse>();
    expect(hour.refused).toBe('limit-visitor');
    expect(hour).not.toHaveProperty('scope');
    expect((await ask(second.app, { type: GENERAL, region: R }, from(second.passOf(OTHER)))).json<ExplainResponse>()).toMatchObject({ made: true });
    expect((await ask(second.app, { type: NO_SCORE, region: R }, from(second.passOf('c'.repeat(32))))).json<ExplainResponse>()).toMatchObject({ refused: 'limit-day', scope: 'address' });
  });
  it('takes the place of the address before the table is asked, so two questions that arrive together cannot both take the last one', async () => {
    const { app, explain, table, passOf } = await setup({ limits: { perAddressDay: 1 } });
    const from = (pass: string) => ({ ...own(pass), 'x-forwarded-for': `${ADDRESS}, 10.0.0.1` });
    // the table holds its first answer back until the other request was refused, or has asked the table too
    const add = table.addToItem.bind(table);
    let open = (): void => {};
    const held = new Promise<void>((go) => { open = go; });
    let asked = 0;
    vi.spyOn(table, 'addToItem').mockImplementation(async (...args) => {
      if (++asked === 2) open();
      await held;
      return add(...args);
    });
    // inject starts a request when it is awaited: both are started here, and the first answer lets the table go on
    const answered = async (pair: { type: string; region: string }, visitor: string): Promise<ExplainResponse> => {
      const res = await ask(app, pair, from(passOf(visitor)));
      open();
      return res.json<ExplainResponse>();
    };
    const bodies = await Promise.all([answered(PAIR, VISITOR), answered({ type: GENERAL, region: R }, OTHER)]);
    expect(bodies.map((body) => body.made).sort()).toEqual([false, true]);
    expect(bodies.filter((body) => body.refused === 'limit-day' && body.scope === 'address')).toHaveLength(1);
    expect(explain).toHaveBeenCalledTimes(1);
  });
  it('gives the address its place back when the table fails, so its next question is not refused for it', async () => {
    const { app, explain, table, passOf } = await setup({ limits: { perAddressDay: 1 } });
    const from = (pass: string) => ({ ...own(pass), 'x-forwarded-for': `${ADDRESS}, 10.0.0.1` });
    vi.spyOn(table, 'addToItem').mockRejectedValueOnce(new Error('the table is away'));
    expect((await ask(app, PAIR, from(passOf(VISITOR)))).statusCode).toBe(500);
    expect(explain).not.toHaveBeenCalled();
    expect((await ask(app, PAIR, from(passOf(VISITOR)))).json<ExplainResponse>()).toMatchObject({ made: true, refused: null });
  });
  it('says that a pair without a price forecast has nothing to explain, and counts nothing', async () => {
    const { app, explain, used, passOf } = await setup();
    const pass = passOf(VISITOR);
    for (const type of [NOTHING, 'zz.large']) {
      const res = await ask(app, { type, region: R }, own(pass));
      expect(res.statusCode).toBe(200);
      expect(res.json<ExplainResponse>()).toEqual({ forecast: null, made: false, refused: 'no-forecast', usage: { day: TODAY, used: 0, limit: 300 }, visitorLeft: 10 });
    }
    const scoreOnly = await setup({ forecast: regionForecast({ prices: {} }) });
    const body = (await ask(scoreOnly.app, PAIR, own(scoreOnly.passOf(VISITOR)))).json<ExplainResponse>();
    expect(body).toMatchObject({ made: false, refused: 'no-forecast', visitorLeft: 10, forecast: { type: GPU, price: null, score: { last: 7 } } });
    // every AZ of the type was left out of the forecast: the reasons are shown, and there is still nothing to recommend
    const leftOut = await setup({ forecast: regionForecast({ prices: {}, skipped: { [priceSeriesId(R, GPU, 'ap-northeast-2a')]: 'value' } }) });
    const none = (await ask(leftOut.app, PAIR, own(leftOut.passOf(VISITOR)))).json<ExplainResponse>();
    expect(none).toMatchObject({ made: false, refused: 'no-forecast', visitorLeft: 10, forecast: { price: { azs: [], skipped: [{ az: 'ap-northeast-2a', reason: 'value' }] } } });
    expect(explain).not.toHaveBeenCalled();
    expect(scoreOnly.explain).not.toHaveBeenCalled();
    expect(leftOut.explain).not.toHaveBeenCalled();
    expect([await used(), await scoreOnly.used(), await leftOut.used()]).toEqual([0, 0, 0]);
  });
  it('refuses a request without a valid pass, from another site, too large or malformed, before anything is called or counted', async () => {
    const { app, explain, table, clock, passOf } = await setup();
    const pass = passOf(VISITOR);
    const status = async (body: unknown, headers: Record<string, string>): Promise<unknown[]> => {
      const res = await ask(app, body, headers);
      return [res.statusCode, res.json()];
    };
    expect(await status(PAIR, own())).toEqual([401, { error: 'pass' }]);
    expect(await status(PAIR, own(`${pass}0`))).toEqual([401, { error: 'pass' }]);
    expect(await status(PAIR, own(''))).toEqual([401, { error: 'pass' }]);
    expect(await status(PAIR, { 'x-visitor-pass': pass })).toEqual([403, { error: 'cross-site' }]);
    expect(await status(PAIR, { ...own(pass), 'sec-fetch-site': 'cross-site' })).toEqual([403, { error: 'cross-site' }]);
    expect((await status({ ...PAIR, pad: 'x'.repeat(2100) }, own(pass)))[0]).toBe(413);
    for (const body of [{ type: GPU, region: 'zz' }, { type: '../x', region: R }, { type: GPU }, { ...PAIR, more: 1 }, [PAIR], '{not json']) {
      expect([body, (await status(body, own(pass)))[0]]).toEqual([body, 400]);
    }
    clock.now += 601;
    expect(await status(PAIR, own(pass))).toEqual([401, { error: 'pass' }]);
    expect(explain).not.toHaveBeenCalled();
    expect(await table.queryItems(PK_FORECAST_USE)).toEqual([]);
  });
  it('answers a failed call with the explanation it had, says that it failed and stores nothing', async () => {
    const failed = await setup({ explain: async (): Promise<ExplainResult> => ({ ok: false, reason: 'refusal', billed: true }) });
    await writeExplanation(failed.table, R, GPU, { ...old, lowestNowAz: 'ap-northeast-2a' });
    const res = await ask(failed.app, PAIR, own(failed.passOf(VISITOR)));
    expect(res.statusCode).toBe(200);
    const body = res.json<ExplainResponse>();
    // the call used tokens, so it stays counted
    expect(body).toMatchObject({ made: false, refused: 'failed', visitorLeft: 9, usage: { used: 1 } });
    expect(body.forecast?.explanation).toEqual(old);
    expect((await failed.table.getItem<StoredExplanation>(forecastPk(R, GPU), SK_EXPLAIN))?.madeAt).toBe(old.madeAt);

    const unbilled = await setup({ explain: async (): Promise<ExplainResult> => ({ ok: false, reason: 'timeout', billed: false }) });
    const none = (await ask(unbilled.app, PAIR, own(unbilled.passOf(VISITOR)))).json<ExplainResponse>();
    expect(none).toMatchObject({ made: false, refused: 'failed', visitorLeft: 10, usage: { used: 0 }, forecast: { explanation: null } });
  });
  it('makes one call for requests of one pair that arrive together', async () => {
    let open!: () => void;
    const gate = new Promise<void>((resolve) => { open = resolve; });
    const fixed = fixedExplainer();
    const { app, explain, used, passOf } = await setup({ explain: async (input) => { await gate; return fixed.explain(input); } });
    const first = ask(app, PAIR, own(passOf(VISITOR))).then((res) => res.json<ExplainResponse>());
    const second = ask(app, PAIR, own(passOf(OTHER))).then((res) => res.json<ExplainResponse>());
    await vi.waitFor(() => expect(explain).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    open();
    const [a, b] = await Promise.all([first, second]);
    expect([a.made, b.made, a.forecast?.explanation?.recommendedAz, b.forecast?.explanation?.recommendedAz]).toEqual([true, true, 'ap-northeast-2c', 'ap-northeast-2c']);
    expect(explain).toHaveBeenCalledTimes(1);
    expect(await used()).toBe(1);
  });
  it('writes the fixed sentences of a local run, without a model, when the server reads its data from a folder', async () => {
    const { app, passOf } = await setup({ dataDir: '/nonexistent', noExplainer: true });
    const body = (await ask(app, PAIR, own(passOf(VISITOR)))).json<ExplainResponse>();
    expect(body).toMatchObject({ made: true, forecast: { explanation: { recommendedAz: 'ap-northeast-2c', confidence: 'medium' } } });
    expect(body.forecast?.explanation?.rationale.ko).toContain('고정 문장');
  });
});

describe('the forecasts in /api/status', () => {
  it('shows the use of the day and when the forecast of each Region was made, and expects the job every hour', async () => {
    const { app, table, passOf } = await setup();
    await table.putItem(PK_COLLECT, `forecast#${R}`, { okAt: NOW - 60, count: 12, errAt: null, err: null });
    await ask(app, PAIR, own(passOf(VISITOR)));
    const body = (await app.inject({ method: 'GET', url: '/api/status' })).json<StatusResponse>();
    expect(body.forecast).toEqual({ day: TODAY, used: 1, limit: 300, generatedAt: { 'us-east-1': null, 'us-west-2': null, 'ap-northeast-1': null, [R]: G } });
    expect(body.jobs.find((job) => job.job === 'forecast')).toMatchObject({ region: R, okAt: NOW - 60, expectedIntervalSec: 3600 });
  });

  it('leaves only the forecast part out when the count of the day cannot be read: the jobs and the chat are answered', async () => {
    const { app, table } = await setup();
    await table.putItem(PK_COLLECT, `forecast#${R}`, { okAt: NOW - 60, count: 12, errAt: null, err: null });
    const read = table.getItem.bind(table);
    vi.spyOn(table, 'getItem').mockImplementation((async (pk: string, sk: string) => {
      if (pk === PK_FORECAST_USE) throw new Error('table down');
      return read(pk, sk);
    }) as typeof table.getItem);
    const res = await app.inject({ method: 'GET', url: '/api/status' });
    expect(res.statusCode).toBe(200);
    const body = res.json<StatusResponse>();
    expect('forecast' in body).toBe(false);
    expect(body.jobs.find((job) => job.job === 'forecast')).toMatchObject({ region: R, okAt: NOW - 60 });
    expect(body.chat).toMatchObject({ questions: 0, calls: 0 });
    expect(body.scores).toMatchObject({ total: 0 });
  });
});

describe('the forecast in the chat', () => {
  type Block = { type: string; content?: unknown };
  it('answers get_forecast from the stored forecast, with a reference to the forecast screen, and asks for no explanation', async () => {
    const model = fakeModel([{ tools: [{ name: 'get_forecast', input: { type: GPU, region: R } }] }, { text: ['An ', 'estimate.'] }]);
    const { app, explain, passOf, used } = await setup({ chatModel: model });
    const res = await app.inject({ method: 'POST', url: '/api/chat', headers: own(passOf(VISITOR)), payload: { lang: 'en', turns: [{ role: 'user', text: `the forecast of ${GPU} in Seoul` }] } });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain(`event: ref\ndata: ${JSON.stringify({ ref: { kind: 'forecast', type: GPU, region: 'icn' } })}`);
    // the second call of the model reads what the tool returned: the stored forecast of the API
    const last = model.calls[1]?.params.messages.at(-1);
    const result = (last?.content as Block[]).find((block) => block.type === 'tool_result');
    const read = JSON.parse(String(result?.content)) as { available: boolean; estimate: boolean; madeAt: string; price: { lowestAz: string; azs: unknown[] } | null };
    expect(read).toMatchObject({ available: true, estimate: true, madeAt: new Date(G * 1000).toISOString().replace('.000Z', 'Z') });
    expect(read.price?.azs.length).toBeGreaterThan(0);
    // reading a forecast is no explanation: Sonnet is not asked and the count of the day stays
    expect(explain).not.toHaveBeenCalled();
    expect(await used()).toBe(0);
  });
});

describe('the API and the serving server', () => {
  it('has no source that names the address of the serving server or builds its client', () => {
    const dir = fileURLToPath(new URL('..', import.meta.url));
    const files = readdirSync(dir, { recursive: true }).map(String).filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'));
    expect(files.length).toBeGreaterThan(20);
    for (const file of files) expect(readFileSync(join(dir, file), 'utf8'), file).not.toMatch(/CHRONOS_URL|makeHttpEngine|ForecastEngine/);
  });
});
