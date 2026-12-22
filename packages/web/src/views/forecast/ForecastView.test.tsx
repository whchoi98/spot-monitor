import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PATH_STEPS, REGIONS, formatUsd } from '@spot-monitor/shared';
import type { AzForecast, ExplainResponse, ForecastAccuracy, ForecastExplanation, ForecastResponse, ForecastSummary, Horizon, HorizonForecast, ScoreForecast } from '@spot-monitor/shared';
import { shortDateTime } from '../../app/time.js';
import { resetBrowser } from '../../testing/dom.js';
import css from './ForecastView.module.css?raw';

// the charts are not drawn here: the tests read what the screen hands them
const charts = vi.hoisted(() => ({ line: [] as Array<Record<string, unknown>>, heat: [] as Array<Record<string, unknown>> }));
vi.mock('ztd-charts', async (original) => ({
  ...(await original<typeof import('ztd-charts')>()),
  LineChart: (props: Record<string, unknown>) => {
    charts.line.push(props);
    return <div data-chart-stub="line" aria-label={String(props['ariaLabel'])} />;
  },
  Heatmap: (props: Record<string, unknown>) => {
    charts.heat.push(props);
    return <div data-chart-stub="heat" aria-label={String(props['ariaLabel'])} />;
  },
}));

const R = 'ap-northeast-2';
const OTHER = 'us-east-1';
/** the forecast time: a full hour */
const G = 1_797_681_600;
/** the clock of these tests: half an hour after the forecast */
const NOW = G + 1800;
const GPU = 'g6e.4xlarge';
const GENERAL = 'm7g.large';
const AZ_A = 'ap-northeast-2a';
const AZ_C = 'ap-northeast-2c';
const MODEL = 'chronos-3-base@b65dbfd2';
/** the name of a Region on its button: its short code in capitals, then its name */
const tab = (code: string) => new RegExp(`^${REGIONS.find((region) => region.code === code)?.short.toUpperCase()} `);

const CATALOG_PATH = '/api/catalog/instances';
const EXPLAIN_PATH = '/api/forecast/explain';
const PASS_PATH = '/api/presence/pass';
const forecastPath = (type: string, region = R) => `/api/forecast?type=${type}&region=${region}`;
const pricePath = (type: string, region = R) => `/api/series?kind=price&region=${region}&type=${type}&days=14`;
const scorePath = (config: string, region = R) => `/api/series?kind=score&region=${region}&config=${encodeURIComponent(config)}&days=14`;

const spec = (type: string, gpu: boolean) => {
  const [family, size] = type.split('.') as [string, string];
  return { type, family, size, vcpu: 4, memMiB: 16384, arch: ['x86_64'], gpu: gpu ? { name: 'L40S', maker: 'NVIDIA', count: 1, memMiBEach: 46068, memMiBTotal: 46068 } : null };
};
/** a catalog in which the home Region offers `types` and the other Region the general type alone */
const catalogOf = (types: string[]) => ({
  builtAt: G,
  regions: {
    [R]: { offerings: Object.fromEntries(types.map((type) => [type, [AZ_A, AZ_C]])), onDemand: {} },
    [OTHER]: { offerings: { [GENERAL]: ['us-east-1a'] }, onDemand: {} },
  },
  specs: Object.fromEntries([...types, 'p5.48xlarge'].map((type) => [type, spec(type, type !== GENERAL)])),
});

const at = (horizon: Horizon, low: number, mid: number, high: number, direction: HorizonForecast['direction']): HorizonForecast => ({
  horizon, targetAt: G + (horizon === '24h' ? 24 : 168) * 3600, low, mid, high, direction,
});
const pathOf = (low: number, mid: number, high: number) => PATH_STEPS.map((step) => ({ step, low, mid, high }));
const azA: AzForecast = {
  az: AZ_A, azId: 'apne2-az1', last: 1, avg7: 1.02, historyDays: 90,
  horizons: [at('24h', 0.95, 1.05, 1.2, 'up'), at('7d', 0.8, 0.9, 1.1, 'down')],
  path: pathOf(0.95, 1.05, 1.2),
};
const azC: AzForecast = {
  az: AZ_C, azId: 'apne2-az3', last: 0.8, avg7: 0.8, historyDays: 90,
  horizons: [at('24h', 0.78, 0.8, 0.83, 'flat'), at('7d', 0.7, 0.81, 0.9, 'flat')],
  path: pathOf(0.78, 0.8, 0.83),
};
const score: ScoreForecast = {
  configId: `t:${GPU}`, kind: 'type', last: 7, avg7: 7.2, historyDays: 30,
  horizons: [at('24h', 6.2, 7.4, 8.6, 'flat'), at('7d', 3.5, 5.6, 8.4, 'down')],
  path: pathOf(6.2, 7.4, 8.6),
};
const accuracy = (horizon: Horizon, over: Partial<ForecastAccuracy> = {}): ForecastAccuracy => ({
  horizon, scope: 'own', n: 120, backtestN: 0, mape: 1.374, mapePrev: 1.989, mapeAvg7: 5.68, hitRate: 0.771, ...over,
});
const explanation = (over: Partial<ForecastExplanation> = {}): ForecastExplanation => ({
  madeAt: G + 600, basedOn: G, recommendedAz: AZ_A, confidence: 'medium',
  summary: { ko: '24시간 뒤 가격은 지금과 비슷한 수준으로 추정됩니다', en: 'The price in 24 hours is estimated to be close to the price now' },
  rationale: { ko: 'P50이 현재 가격의 2% 안에 있어 보합으로 추정합니다', en: 'P50 is within 2% of the price now, so it is estimated to stay level' },
  ...over,
});
const summary = (over: Partial<ForecastSummary> = {}): ForecastSummary => ({
  type: GPU, region: R, model: MODEL, generatedAt: G,
  price: { azs: [azA, azC], lowestAz: AZ_C, skipped: [] },
  score, scoreMissing: null, explanation: null,
  accuracy: { price: [accuracy('24h'), accuracy('7d', { mape: 7.058, mapePrev: 7.933, mapeAvg7: 9.792, hitRate: 0.792, n: 80 })], score: [accuracy('24h', { n: 40 })] },
  ...over,
});
/** the window of the server in which a stored explanation is answered as it is: 12 hours */
const WINDOW = 12 * 3600;
const answer = (over: Partial<ForecastResponse> = {}): ForecastResponse => ({
  forecast: summary(), usage: { day: '2026-12-19', used: 12, limit: 300 }, profile: null, explainCacheSec: WINDOW, ...over,
});
const explained = (over: Partial<ExplainResponse> = {}): ExplainResponse => ({
  forecast: summary({ explanation: explanation() }), made: true, refused: null, usage: { day: '2026-12-19', used: 13, limit: 300 }, visitorLeft: 9, ...over,
});
const points = (value: number): Array<[number, number]> => [[G - 20 * 86_400, value * 0.9], [G - 86_400, value]];

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

interface Call {
  path: string;
  method: string;
  body: unknown;
  headers: Record<string, string>;
}
interface MountOptions {
  url?: string;
  watch?: string[];
  lang?: 'en';
  /** the types the home Region offers; default: the watched ones */
  offered?: string[];
  /** GET answers by path, over the defaults */
  gets?: Record<string, unknown>;
  /** what the browser gives as its time zone, in minutes behind UTC */
  zoneOffset?: number;
  /** what the explain route answers; default: an explanation that was made */
  explain?: (call: Call) => Response | Promise<Response>;
  /** the browser keeps no visitor cookie: the server hands out no pass */
  noPass?: boolean;
  /** an answer of its own to a GET; undefined leaves the request to `gets` */
  respond?: (call: Call) => Response | Promise<Response> | undefined;
}

async function mount(options: MountOptions = {}) {
  vi.resetModules();
  resetBrowser(options.url ?? '/forecast');
  const watch = options.watch ?? [GPU];
  localStorage.setItem('sm.watch', JSON.stringify(watch));
  if (options.lang) localStorage.setItem('sm.lang', options.lang);
  // the clock alone is fixed: requests and the screen go on in real time
  vi.useFakeTimers({ toFake: ['Date'], now: NOW * 1000 });
  if (options.zoneOffset != null) vi.spyOn(Date.prototype, 'getTimezoneOffset').mockReturnValue(options.zoneOffset);
  charts.line.length = 0;
  charts.heat.length = 0;
  const gets: Record<string, unknown> = {
    [CATALOG_PATH]: catalogOf(options.offered ?? watch),
    [forecastPath(GPU)]: answer(),
    [pricePath(GPU)]: { kind: 'price', region: R, type: GPU, days: 14, series: [{ az: AZ_A, points: points(1) }, { az: AZ_C, points: points(0.8) }] },
    [scorePath(`t:${GPU}`)]: { kind: 'score', region: R, config: `t:${GPU}`, days: 14, series: [{ az: R, points: points(7) }] },
    ...options.gets,
  };
  const calls: Call[] = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const method = init?.method ?? 'GET';
    const call: Call = { path, method, body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : null, headers: Object.fromEntries(new Headers(init?.headers).entries()) };
    calls.push(call);
    if (method === 'POST' && path === PASS_PATH) return options.noPass ? json({ error: 'visitor' }, 401) : json({ pass: 'pass-1', exp: NOW + 600 });
    if (method === 'POST' && path === EXPLAIN_PATH) return (options.explain ?? (() => json(explained())))(call);
    const own = method === 'GET' ? options.respond?.(call) : undefined;
    if (own !== undefined) return own;
    const found = gets[path];
    return found === undefined ? json({ error: 'not-found' }, 404) : json(found);
  });
  const { ForecastView } = await import('./ForecastView.js');
  const view = render(<ForecastView />);
  return { ...view, calls, asked: () => calls.filter((call) => call.method === 'GET').map((call) => call.path) };
}

const root = () => document.querySelector<HTMLElement>('[data-view="forecast"]')!;
const cardNames = () => [...root().querySelectorAll<HTMLElement>('[data-card]')].map((card) => card.dataset['card']);
/** the card of a type, once its forecast is on screen */
const card = async (type = GPU) => {
  await waitFor(() => expect(root().querySelector(`[data-card="${type}"] [data-head]`)).not.toBeNull());
  return root().querySelector<HTMLElement>(`[data-card="${type}"]`)!;
};
const part = (within_: HTMLElement, selector: string) => within_.querySelector<HTMLElement>(selector);
const horizonText = (section: HTMLElement, horizon: Horizon, what: 'mid' | 'range' | 'direction') => part(section, `[data-horizon="${horizon}"] [data-${what}]`)?.textContent;
/** the last properties a chart of a kind got, found by a word of its accessible name */
const lineOf = (word: string) => [...charts.line].reverse().find((props) => String(props['ariaLabel']).includes(word));
const types = (n: number) => Array.from({ length: n }, (_, i) => `c7g.${i + 1}xlarge`);

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('ForecastView screen', () => {
  it('offers the four Regions and puts the chosen one in the address', async () => {
    await mount();
    await card();
    const tabs = within(root()).getByRole('radiogroup', { name: '리전' });
    expect(within(tabs).getAllByRole('radio').length).toBe(4);
    expect((within(tabs).getByRole('radio', { name: tab(R) }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(within(tabs).getByRole('radio', { name: tab(OTHER) }));
    expect(new URLSearchParams(location.search).get('region')).toBe(OTHER);
  });

  it('shows one card per watched type and says that every value is an estimate', async () => {
    const { asked } = await mount({ watch: [GPU, GENERAL], gets: { [forecastPath(GENERAL)]: answer({ forecast: summary({ type: GENERAL }) }) } });
    await card(GENERAL);
    expect(cardNames()).toEqual([GPU, GENERAL]);
    expect(asked()).toContain(forecastPath(GPU));
    expect(asked()).toContain(forecastPath(GENERAL));
    expect(root().textContent).toContain('추정');
  });

  it('shows 12 cards and the next 12 on "더 보기"', async () => {
    const watch = types(30);
    await mount({ watch });
    await waitFor(() => expect(cardNames().length).toBe(12));
    const more = root().querySelector<HTMLElement>('[data-more]')!;
    expect(more.textContent).toBe('더 보기 (남은 타입 18개)');
    fireEvent.click(more);
    expect(cardNames()).toEqual(watch.slice(0, 24));
    fireEvent.click(root().querySelector<HTMLElement>('[data-more]')!);
    expect(cardNames().length).toBe(30);
    expect(root().querySelector('[data-more]')).toBeNull();
  });

  it('gathers the types the Region does not offer in one line and gives them no card', async () => {
    await mount({ watch: [GPU, 'p5.48xlarge', 'x9.large'], offered: [GPU] });
    await card();
    expect(cardNames()).toEqual([GPU]);
    expect(root().querySelector('[data-missing]')?.textContent).toBe('이 리전에 없는 타입 2개: p5.48xlarge, x9.large');
  });

  it('says how to watch a type and links to the status screen when nothing is watched', async () => {
    await mount({ watch: [] });
    const empty = await waitFor(() => {
      const found = root().querySelector<HTMLElement>('[data-empty]');
      expect(found).not.toBeNull();
      return found!;
    });
    expect(empty.textContent).toContain('관심 타입이 없습니다');
    expect(within(empty).getByRole('link', { name: '현황으로 이동' }).getAttribute('href')).toBe('/');
    expect(cardNames()).toEqual([]);
  });

  it('puts the type of the address first, and offers to watch it when it is not watched', async () => {
    await mount({ url: `/forecast?type=${GPU}`, watch: [GENERAL], offered: [GENERAL, GPU], gets: { [forecastPath(GENERAL)]: answer({ forecast: summary({ type: GENERAL }) }) } });
    const first = await card(GPU);
    expect(cardNames()).toEqual([GPU, GENERAL]);
    fireEvent.click(within(first).getByRole('button', { name: '관심 타입에 추가' }));
    expect(JSON.parse(localStorage.getItem('sm.watch') ?? '[]')).toEqual([GENERAL, GPU]);
    expect(within(first).queryByRole('button', { name: '관심 타입에 추가' })).toBeNull();
    expect(within(await card(GENERAL)).queryByRole('button', { name: '관심 타입에 추가' })).toBeNull();
  });

  it('reads the Region from the address and ignores a type name that is not one', async () => {
    const { asked } = await mount({ url: `/forecast?region=${OTHER}&type=<script>`, watch: [GENERAL], gets: { [forecastPath(GENERAL, OTHER)]: answer({ forecast: summary({ type: GENERAL, region: OTHER }) }) } });
    await card(GENERAL);
    expect(asked()).toContain(forecastPath(GENERAL, OTHER));
    expect(root().querySelector('[data-missing]')).toBeNull();
  });

  it('says so with a way to try again when the catalog does not load', async () => {
    await mount({ gets: { [CATALOG_PATH]: undefined } });
    await waitFor(() => expect(within(root()).getByRole('alert').textContent).toContain('데이터를 불러오지 못했습니다'));
    expect(within(root()).getByRole('button', { name: '다시 시도' })).toBeTruthy();
  });
});

describe('ForecastCard price', () => {
  it('names the type, the model and the forecast time, and says that the values are estimates', async () => {
    await mount();
    const found = await card();
    expect(within(found).getByRole('heading', { level: 2 }).textContent).toBe(GPU);
    expect(found.textContent).toContain(MODEL);
    const head = part(found, '[data-head]')!;
    expect(head.textContent).toContain(`예측 시각 ${shortDateTime('ko', G)}`);
    expect(head.textContent).toContain('추정');
    expect(part(found, '[data-stale]')).toBeNull();
  });

  it('opens on the AZ with the lowest 24-hour median and shows P50, the range and the direction in words for both horizons', async () => {
    await mount();
    const price = part(await card(), '[data-price]')!;
    expect((within(price).getByRole('combobox', { name: 'AZ' }) as HTMLSelectElement).value).toBe(AZ_C);
    expect(horizonText(price, '24h', 'mid')).toBe(formatUsd(0.8));
    expect(horizonText(price, '24h', 'range')).toBe(`P10~P90 ${formatUsd(0.78)}~${formatUsd(0.83)}`);
    expect(horizonText(price, '24h', 'direction')).toBe('보합 추정');
    expect(horizonText(price, '7d', 'mid')).toBe(formatUsd(0.81));
    expect(part(price, '[data-horizon="24h"]')?.textContent).toContain('24시간 뒤');
    expect(part(price, '[data-horizon="7d"]')?.textContent).toContain('7일 뒤');
    expect(part(price, '[data-reference]')).toBeNull();
  });

  it('changes the values of both horizons and the chart with the AZ', async () => {
    await mount();
    const price = part(await card(), '[data-price]')!;
    fireEvent.change(within(price).getByRole('combobox', { name: 'AZ' }), { target: { value: AZ_A } });
    expect(horizonText(price, '24h', 'mid')).toBe(formatUsd(1.05));
    expect(horizonText(price, '24h', 'direction')).toBe('상승 추정');
    expect(horizonText(price, '7d', 'mid')).toBe(formatUsd(0.9));
    expect(horizonText(price, '7d', 'direction')).toBe('하락 추정');
    await waitFor(() => expect(lineOf(AZ_A)).toBeTruthy());
    const rows = lineOf(AZ_A)?.['data'] as Array<{ t: number; value: number }>;
    expect(rows[rows.length - 1]).toMatchObject({ t: (G + 168 * 3600) * 1000, 'Spot 가격': 1.05 });
  });

  it('gives the chart the range from the forecast time on, and the forecast time as where the forecast starts', async () => {
    const { asked } = await mount();
    await card();
    await waitFor(() => expect((lineOf('가격')?.['data'] as unknown[]).length).toBeGreaterThan(10));
    const props = lineOf('가격')!;
    // the fields carry the words of the page: the library writes field names into the tooltip and the table for screen readers
    expect(props).toMatchObject({ x: 't', y: 'Spot 가격', xType: 'date', lower: '하한(추정)', upper: '상한(추정)', bandFrom: 'forecast', animate: false });
    expect(props['annotations']).toEqual([{ type: 'forecast', from: G * 1000 }]);
    expect(props['ariaLabel']).toBe(`${GPU} ${AZ_C} 가격: 지난 14일과 7일 예측(추정)`);
    expect(props['yDomain']).toBeUndefined();
    const rows = props['data'] as Array<Record<string, number | null>>;
    expect(rows.find((row) => row['t'] === G * 1000)).toEqual({ t: G * 1000, 'Spot 가격': 0.8, '하한(추정)': 0.8, '상한(추정)': 0.8 });
    expect(rows[0]?.['하한(추정)']).toBeNull();
    // the past is the history of the AZ on screen, not of the first one
    expect(rows.find((row) => row['t'] === (G - 6 * 3600) * 1000)?.['Spot 가격']).toBe(0.8);
    expect(asked()).toContain(pricePath(GPU));
  });

  it('names the fields of the chart in English on the English page', async () => {
    await mount({ lang: 'en' });
    await card();
    await waitFor(() => expect(lineOf(' price')).toBeDefined());
    expect(lineOf(' price')).toMatchObject({ y: 'Spot price', lower: 'Low (estimate)', upper: 'High (estimate)' });
    await waitFor(() => expect(lineOf('placement score')).toBeDefined());
    expect(lineOf('placement score')).toMatchObject({ y: 'Placement score', lower: 'Low (estimate)', upper: 'High (estimate)' });
  });

  it('marks a forecast from under 14 days of history as a reference, with the days', async () => {
    await mount({ gets: { [forecastPath(GPU)]: answer({ forecast: summary({ price: { azs: [{ ...azC, historyDays: 9 }], lowestAz: AZ_C, skipped: [] } }) }) } });
    expect(part(await card(), '[data-price] [data-reference]')?.textContent).toBe('이력 9일: 참고용');
  });

  it('says that a forecast older than 3 hours is old, with its time', async () => {
    await mount({ gets: { [forecastPath(GPU)]: answer({ forecast: summary({ generatedAt: G - 4 * 3600 }) }) } });
    expect(part(await card(), '[data-stale]')?.textContent).toBe(`오래됨: 예측 시각 ${shortDateTime('ko', G - 4 * 3600)}`);
  });

  it('lists the AZs without a forecast with the reason of each', async () => {
    const price = { azs: [azC], lowestAz: AZ_C, skipped: [{ az: AZ_A, reason: 'short' as const }, { az: 'ap-northeast-2b', reason: 'engine' as const }] };
    await mount({ gets: { [forecastPath(GPU)]: answer({ forecast: summary({ price }) }) } });
    const items = [...part(await card(), '[data-price] [data-skipped]')!.querySelectorAll('li')].map((li) => li.textContent);
    expect(items).toEqual([`${AZ_A} 이력이 짧아 예측 없음`, 'ap-northeast-2b 모델이 응답하지 않아 예측 없음']);
  });

  it('gives the reason in place of the chart when there is no price forecast', async () => {
    await mount({ gets: { [forecastPath(GPU)]: answer({ forecast: summary({ price: null }) }) } });
    const price = part(await card(), '[data-price]')!;
    expect(part(price, '[data-price-none]')?.textContent).toBe('가격 예측이 아직 없습니다');
    expect(within(price).queryByRole('combobox')).toBeNull();
    expect(lineOf('가격')).toBeUndefined();
  });

  it('says that a type has no forecast yet, and offers to try again when the request fails', async () => {
    await mount({ watch: [GPU, GENERAL], gets: { [forecastPath(GPU)]: answer({ forecast: null }) } });
    await waitFor(() => expect(root().querySelector(`[data-card="${GPU}"]`)?.textContent).toContain('이 타입의 예측이 아직 없습니다'));
    const failed = root().querySelector<HTMLElement>(`[data-card="${GENERAL}"]`)!;
    await waitFor(() => expect(within(failed).getByRole('alert').textContent).toContain('데이터를 불러오지 못했습니다'));
    expect(within(failed).getByRole('button', { name: '다시 시도' })).toBeTruthy();
  });
});

describe('ForecastCard score', () => {
  it('shows the median as a whole number with its range, for the Region and the configuration it was asked for', async () => {
    await mount();
    const section = part(await card(), '[data-score]')!;
    expect(horizonText(section, '24h', 'mid')).toBe('7');
    expect(horizonText(section, '24h', 'range')).toBe('P10~P90 6~9');
    expect(horizonText(section, '24h', 'direction')).toBe('보합 추정');
    expect(horizonText(section, '7d', 'mid')).toBe('6');
    expect(horizonText(section, '7d', 'range')).toBe('P10~P90 4~8');
    expect(horizonText(section, '7d', 'direction')).toBe('하락 추정');
    expect(part(section, '[data-scope]')?.textContent).toBe(`리전 단위, 타입 ${GPU} 구성`);
    expect(part(section, '[data-reference]')).toBeNull();
  });

  it('names a family configuration as a 계열', async () => {
    const family: ScoreForecast = { ...score, configId: 'f:m7g', kind: 'family' };
    await mount({ gets: { [forecastPath(GPU)]: answer({ forecast: summary({ score: family }) }) } });
    expect(part(await card(), '[data-score] [data-scope]')?.textContent).toBe('리전 단위, m7g 계열 구성');
  });

  it('marks a score forecast from under 14 days of history as a reference, and from under a day as such', async () => {
    await mount({ gets: { [forecastPath(GPU)]: answer({ forecast: summary({ score: { ...score, historyDays: 2 } }) }) } });
    expect(part(await card(), '[data-score] [data-reference]')?.textContent).toBe('이력 14일 미만: 참고용');
    cleanup();
    await mount({ gets: { [forecastPath(GPU)]: answer({ forecast: summary({ score: { ...score, historyDays: 0 } }) }) } });
    expect(part(await card(), '[data-score] [data-reference]')?.textContent).toBe('이력 1일 미만: 참고용');
  });

  it('says why a type has no score forecast', async () => {
    await mount({ gets: { [forecastPath(GPU)]: answer({ forecast: summary({ score: null, scoreMissing: 'short' }) }) } });
    expect(part(await card(), '[data-score] [data-score-missing]')?.textContent).toBe('관측이 5개 미만이라 예측 없음');
    cleanup();
    await mount({ gets: { [forecastPath(GPU)]: answer({ forecast: summary({ score: null, scoreMissing: 'no-config' }) }) } });
    expect(part(await card(), '[data-score] [data-score-missing]')?.textContent).toBe('점수를 수집하지 않는 타입');
    expect(lineOf('placement score')).toBeUndefined();
  });

  it('draws the score from 1 to 10 with its range from the forecast time on', async () => {
    const { asked } = await mount();
    await card();
    await waitFor(() => expect((lineOf('placement score')?.['data'] as unknown[]).length).toBeGreaterThan(10));
    const props = lineOf('placement score')!;
    expect(props['yDomain']).toEqual([1, 10]);
    expect(props).toMatchObject({ y: 'placement score', lower: '하한(추정)', upper: '상한(추정)', bandFrom: 'forecast', animate: false });
    expect(props['annotations']).toEqual([{ type: 'forecast', from: G * 1000 }]);
    expect(props['ariaLabel']).toBe(`${GPU} placement score: 지난 14일과 7일 예측(추정)`);
    expect(asked()).toContain(scorePath(`t:${GPU}`));
  });

  it('shows the weekly profile as a heatmap in the time zone of the browser, and none without cells', async () => {
    await mount();
    await card();
    expect(charts.heat.length).toBe(0);
    expect(root().querySelector('[data-profile]')).toBeNull();
    cleanup();
    // under 14 days of history the server sends the days without cells
    await mount({ gets: { [forecastPath(GPU)]: answer({ profile: { days: 5, cells: null } }) } });
    await card();
    expect(charts.heat.length).toBe(0);
    expect(root().querySelector('[data-profile]')).toBeNull();
    cleanup();
    const cells = Array.from({ length: 168 }, (_, i) => (i === 0 ? 9 : i === 1 ? null : 5));
    // nine hours ahead of UTC
    await mount({ zoneOffset: -540, gets: { [forecastPath(GPU)]: answer({ profile: { days: 30, cells } }) } });
    const found = await card();
    expect(part(found, '[data-profile]')?.textContent).toContain('요일과 시간대별 평균 placement score, 최근 30일');
    const props = charts.heat[charts.heat.length - 1]!;
    expect(props).toMatchObject({ x: 'x', y: 'y', value: 'value', animate: false });
    const rows = props['data'] as Array<{ x: string; y: string; value: number }>;
    expect(rows.length).toBe(167);
    // Monday 00:00 in UTC is Monday 09:00 there
    expect(rows.find((row) => row.value === 9)).toEqual({ x: '09', y: '월', value: 9 });
    expect(new Set(rows.map((row) => row.y)).size).toBe(7);
  });
});

describe('ForecastCard explanation', () => {
  const withExplanation = (over: Partial<ForecastExplanation> = {}) => ({ [forecastPath(GPU)]: answer({ forecast: summary({ explanation: explanation(over) }) }) });

  it('shows the summary, the grounds, the recommended AZ, the confidence and when it was written', async () => {
    await mount({ gets: withExplanation() });
    const found = await card();
    const section = part(found, '[data-explanation]')!;
    expect(part(section, '[data-summary]')?.textContent).toBe('24시간 뒤 가격은 지금과 비슷한 수준으로 추정됩니다');
    expect(part(section, '[data-grounds]')?.textContent).toBe('근거 P50이 현재 가격의 2% 안에 있어 보합으로 추정합니다');
    expect(part(section, '[data-advice]')?.parentElement?.textContent).toBe(`가격 기준 권고(추정)${AZ_A}`);
    expect(part(section, '[data-confidence]')?.parentElement?.textContent).toBe('신뢰도보통');
    expect(part(section, '[data-made]')?.parentElement?.textContent).toBe(`설명 시각${shortDateTime('ko', G + 600)}`);
    expect(part(section, '[data-older]')).toBeNull();
    expect(within(section).queryByRole('button', { name: '설명 실행' })).toBeNull();
    // the card opens on the AZ the explanation recommends
    expect((within(found).getByRole('combobox', { name: 'AZ' }) as HTMLSelectElement).value).toBe(AZ_A);
  });

  it('says that an explanation was written from an earlier forecast', async () => {
    await mount({ gets: withExplanation({ basedOn: G - 3600 }) });
    expect(part(await card(), '[data-explanation] [data-older]')?.textContent).toBe('이전 예측 기준 설명');
  });

  it('asks for an explanation with the visitor pass on "설명 실행" and shows what comes back', async () => {
    let release: (response: Response) => void = () => undefined;
    const waiting = new Promise<Response>((resolve) => {
      release = resolve;
    });
    const { calls } = await mount({ explain: () => waiting });
    const section = part(await card(), '[data-explanation]')!;
    expect(part(section, '[data-summary]')).toBeNull();
    expect(part(section, '[data-usage]')?.textContent).toBe('오늘 남은 설명 288회');
    const live = part(section, '[data-explain-state]')!;
    expect(live.getAttribute('aria-live')).toBe('polite');
    expect(live.textContent).toBe('');
    const button = within(section).getByRole('button', { name: '설명 실행' }) as HTMLButtonElement;
    fireEvent.click(button);
    await waitFor(() => expect(calls.some((call) => call.path === EXPLAIN_PATH)).toBe(true));
    expect(button.disabled).toBe(true);
    expect(live.textContent).toBe('설명을 만드는 중입니다');
    const sent = calls.find((call) => call.path === EXPLAIN_PATH)!;
    expect(sent.method).toBe('POST');
    expect(sent.body).toEqual({ type: GPU, region: R });
    expect(sent.headers['x-visitor-pass']).toBe('pass-1');
    // without this header the server answers 403: a page of another site cannot add it
    expect(sent.headers['x-spot-monitor']).toBe('1');
    release(json(explained()));
    await waitFor(() => expect(part(section, '[data-summary]')?.textContent).toBe('24시간 뒤 가격은 지금과 비슷한 수준으로 추정됩니다'));
    expect(live.textContent).toBe('설명을 만들었습니다');
    expect(part(section, '[data-usage]')?.textContent).toBe('오늘 남은 설명 287회');
    expect(part(section, '[data-visitor-left]')?.textContent).toBe('이 브라우저에서 이번 시간에 남은 횟수 9회');
    expect(within(section).queryByRole('button', { name: '설명 실행' })).toBeNull();
  });

  it('offers no new explanation while the stored one is younger than the window the server answers with', async () => {
    await mount({ gets: withExplanation({ madeAt: NOW - 11 * 3600, basedOn: G - 11 * 3600 }) });
    const section = part(await card(), '[data-explanation]')!;
    expect(part(section, '[data-summary]')).not.toBeNull();
    expect(within(section).queryByRole('button')).toBeNull();
  });

  it('offers "설명 다시 실행" once the stored explanation is older than that window, and sends the request of the first run', async () => {
    const { calls } = await mount({ gets: withExplanation({ madeAt: NOW - 13 * 3600, basedOn: G - 13 * 3600 }) });
    const section = part(await card(), '[data-explanation]')!;
    expect(part(section, '[data-summary]')).not.toBeNull();
    expect(within(section).queryByRole('button', { name: '설명 실행' })).toBeNull();
    fireEvent.click(within(section).getByRole('button', { name: '설명 다시 실행' }));
    await waitFor(() => expect(part(section, '[data-explain-state]')?.textContent).toBe('설명을 만들었습니다'));
    const sent = calls.find((call) => call.path === EXPLAIN_PATH)!;
    expect(sent.method).toBe('POST');
    expect(sent.body).toEqual({ type: GPU, region: R });
    expect(sent.headers['x-spot-monitor']).toBe('1');
    expect(sent.headers['x-visitor-pass']).toBe('pass-1');
    // the explanation that came back is younger than the window
    expect(within(section).queryByRole('button')).toBeNull();
  });

  it('takes the window from the answer of the server and names the button in English', async () => {
    const hourOld = { forecast: summary({ explanation: explanation({ madeAt: NOW - 2 * 3600 }) }) };
    await mount({ gets: { [forecastPath(GPU)]: answer({ ...hourOld, explainCacheSec: 3600 }) } });
    expect(within(part(await card(), '[data-explanation]')!).getByRole('button', { name: '설명 다시 실행' })).not.toBeNull();
    cleanup();
    await mount({ lang: 'en', gets: { [forecastPath(GPU)]: answer({ ...hourOld, explainCacheSec: 3 * 3600 }) } });
    expect(within(part(await card(), '[data-explanation]')!).queryByRole('button')).toBeNull();
    cleanup();
    await mount({ lang: 'en', gets: { [forecastPath(GPU)]: answer({ ...hourOld, explainCacheSec: 3600 }) } });
    expect(within(part(await card(), '[data-explanation]')!).getByRole('button', { name: 'Run the explanation again' })).not.toBeNull();
  });

  it('says a different sentence for each refusal and leaves the button to run it again', async () => {
    const sentences: Array<[ExplainResponse['refused'], string, ExplainResponse['scope']?]> = [
      ['limit-visitor', '이 브라우저의 이번 시간 한도를 다 썼습니다. 남은 횟수 0회, 다음 시간에 다시 실행할 수 있습니다'],
      ['limit-day', '오늘의 설명 한도 300회를 다 썼습니다. 내일(UTC) 다시 실행할 수 있습니다'],
      ['limit-day', '이 네트워크 주소의 오늘 설명 한도를 다 썼습니다. 내일(UTC) 다시 실행할 수 있습니다', 'address'],
      ['failed', '설명을 만들지 못했습니다. 다시 실행해 주세요'],
      ['no-forecast', '설명할 가격 예측이 없습니다'],
    ];
    for (const [refused, sentence, scope] of sentences) {
      cleanup();
      await mount({ explain: () => json(explained({ forecast: summary(), made: false, refused, ...(scope ? { scope } : {}), visitorLeft: refused === 'limit-visitor' ? 0 : 4 })) });
      const section = part(await card(), '[data-explanation]')!;
      fireEvent.click(within(section).getByRole('button', { name: '설명 실행' }));
      await waitFor(() => expect(part(section, '[data-explain-state]')?.textContent).toBe(sentence));
      expect((within(section).getByRole('button', { name: '설명 실행' }) as HTMLButtonElement).disabled).toBe(false);
      expect(part(section, '[data-summary]')).toBeNull();
    }
  });

  it('asks for a new pass once when the server refuses the pass, and says so when the request fails', async () => {
    let asks = 0;
    const { calls } = await mount({ explain: () => ((asks += 1) === 1 ? json({ error: 'pass' }, 401) : json(explained())) });
    const section = part(await card(), '[data-explanation]')!;
    fireEvent.click(within(section).getByRole('button', { name: '설명 실행' }));
    await waitFor(() => expect(part(section, '[data-explain-state]')?.textContent).toBe('설명을 만들었습니다'));
    expect(calls.filter((call) => call.path === '/api/presence/pass').length).toBe(2);
    cleanup();
    await mount({ explain: () => json({ error: 'internal' }, 500) });
    const failed = part(await card(), '[data-explanation]')!;
    fireEvent.click(within(failed).getByRole('button', { name: '설명 실행' }));
    await waitFor(() => expect(part(failed, '[data-explain-state]')?.textContent).toBe('설명을 만들지 못했습니다. 다시 실행해 주세요'));
    expect((within(failed).getByRole('button', { name: '설명 실행' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('tells a browser that gets no visitor pass to allow cookies, and sends no explanation request', async () => {
    const { calls } = await mount({ noPass: true, gets: { '/api/presence': { error: 'no-visitor' } } });
    const section = part(await card(), '[data-explanation]')!;
    fireEvent.click(within(section).getByRole('button', { name: '설명 실행' }));
    await waitFor(() => expect(part(section, '[data-explain-state]')?.textContent).toBe('방문 확인이 되지 않아 설명을 실행하지 못했습니다. 이 사이트의 쿠키를 허용한 뒤 페이지를 새로 고쳐 주세요'));
    expect(calls.filter((call) => call.path === EXPLAIN_PATH)).toHaveLength(0);
    expect((within(section).getByRole('button', { name: '설명 실행' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('writes the screen and the explanation in English for an English reader', async () => {
    await mount({ lang: 'en', gets: withExplanation() });
    const found = await card();
    expect(part(found, '[data-summary]')?.textContent).toBe('The price in 24 hours is estimated to be close to the price now');
    expect(part(found, '[data-grounds]')?.textContent).toContain('P50 is within 2% of the price now');
    expect(part(found, '[data-advice]')?.parentElement?.textContent).toBe(`Advice by price (estimate)${AZ_A}`);
    expect(horizonText(part(found, '[data-price]')!, '24h', 'direction')).toBe('Estimated to rise');
    expect(part(found, '[data-head]')?.textContent).toContain('estimate');
    expect(found.textContent).not.toMatch(/[가-힣]/);
  });
});

describe('ForecastCard errors', () => {
  const cells = (table: HTMLElement, horizon: Horizon) => [...table.querySelectorAll(`tr[data-horizon="${horizon}"] > *`)].map((cell) => cell.textContent);

  it('lists for price and score the error of Chronos-3, of the previous value and of the 7-day average, the hit rate and the samples', async () => {
    await mount();
    const found = await card();
    const price = within(found).getByRole('table', { name: '가격 예측 오차' });
    expect([...price.querySelectorAll('thead th')].map((th) => th.textContent)).toEqual(['예측 기간', 'Chronos-3 P50 오차', '직전 값 오차', '7일 평균 오차', '범위 적중률 (기대 80%)', '표본 수']);
    expect(cells(price, '24h')).toEqual(['24시간 뒤', '1.4%', '2.0%', '5.7%', '77.1%', '120']);
    expect(cells(price, '7d')).toEqual(['7일 뒤', '7.1%', '7.9%', '9.8%', '79.2%', '80']);
    const scoreTable = within(found).getByRole('table', { name: 'placement score 예측 오차' });
    expect(cells(scoreTable, '24h')).toEqual(['24시간 뒤', '1.4%', '2.0%', '5.7%', '77.1%', '40']);
    expect(part(found, '[data-accuracy="price"] [data-scope-note]')).toBeNull();
    expect(part(found, '[data-accuracy="price"] [data-backtest]')).toBeNull();
  });

  it('says whose values the table shows when the type has too few samples of its own', async () => {
    const group = { price: [accuracy('24h', { scope: 'group' })], score: [accuracy('24h', { scope: 'group' })] };
    await mount({ gets: { [forecastPath(GPU)]: answer({ forecast: summary({ accuracy: group }) }) } });
    const found = await card();
    expect(part(found, '[data-accuracy="price"] [data-scope-note]')?.textContent).toBe('이 타입의 표본이 적어 GPU 전체 값');
    expect(part(found, '[data-accuracy="score"] [data-scope-note]')?.textContent).toBe('이 구성의 표본이 적어 전체 구성 값');
    cleanup();
    const general = 'm7g.large';
    await mount({ watch: [general], gets: { [forecastPath(general)]: answer({ forecast: summary({ type: general, accuracy: group }) }) } });
    expect(part(await card(general), '[data-accuracy="price"] [data-scope-note]')?.textContent).toBe('이 타입의 표본이 적어 일반 타입 전체 값');
  });

  it('counts the backtest samples a row includes', async () => {
    const withBacktest = { price: [accuracy('24h', { backtestN: 96 }), accuracy('7d')], score: [] };
    await mount({ gets: { [forecastPath(GPU)]: answer({ forecast: summary({ accuracy: withBacktest }) }) } });
    const found = await card();
    expect([...found.querySelectorAll('[data-accuracy="price"] [data-backtest]')].map((p) => p.textContent)).toEqual(['24시간 뒤: 백테스트 표본 96개 포함(한 예측 시점 기준)']);
  });

  it('says that nothing was evaluated yet for no rows and for rows without samples', async () => {
    await mount({ gets: { [forecastPath(GPU)]: answer({ forecast: summary({ accuracy: { price: [], score: [accuracy('24h', { n: 0 })] } }) }) } });
    const found = await card();
    expect(part(found, '[data-accuracy="price"]')?.textContent).toContain('평가할 예측이 아직 없음');
    expect(part(found, '[data-accuracy="score"]')?.textContent).toContain('평가할 예측이 아직 없음');
    expect(within(found).queryByRole('table')).toBeNull();
  });

  it('keeps the rows of the tables at the height of a table row, 36px', () => {
    expect(css).toMatch(/\.table tbody tr\s*\{[^}]*height:\s*var\(--row-h\)/);
    expect(css).not.toMatch(/gradient|border-left:\s*[2-9]px/);
  });
});

describe('ForecastCard labels of the value the forecast starts from', () => {
  it('calls it the price, and the score, at the forecast time: it is not the value of this moment', async () => {
    await mount();
    const found = await card();
    expect(part(found, '[data-price] [data-now]')?.textContent).toBe(`예측 시점 가격 ${formatUsd(azC.last)}`);
    expect(part(found, '[data-score] [data-now]')?.textContent).toBe('예측 시점 점수 7');
    cleanup();
    await mount({ lang: 'en' });
    const en = await card();
    expect(part(en, '[data-price] [data-now]')?.textContent).toBe(`Price at forecast time ${formatUsd(azC.last)}`);
    expect(part(en, '[data-score] [data-now]')?.textContent).toBe('Score at forecast time 7');
  });
});

describe('ForecastCard series that could not be read', () => {
  const priceBody = { kind: 'price', region: R, type: GPU, days: 14, series: [{ az: AZ_A, points: points(1) }, { az: AZ_C, points: points(0.8) }] };
  const refused = (seconds?: number) =>
    new Response(JSON.stringify({ error: 'rate-limited' }), { status: 429, headers: { 'content-type': 'application/json', ...(seconds == null ? {} : { 'retry-after': String(seconds) }) } });
  const lost = (found: HTMLElement) => part(found, '[data-series-failed]');

  it('says in one line that the history could not be read, offers to read it again, and draws no chart without its past', async () => {
    await mount({ respond: (call) => (call.path === pricePath(GPU) ? json({ error: 'internal' }, 500) : undefined) });
    const found = await card();
    await waitFor(() => expect(lost(found)).not.toBeNull());
    expect(found.querySelectorAll('[data-series-failed]').length).toBe(1);
    expect(lost(found)!.textContent).toContain('지난 14일 이력을 불러오지 못했습니다');
    expect(lost(found)!.textContent).not.toMatch(/[·—→/]/);
    expect(within(lost(found)!).getByRole('button', { name: '다시 불러오기' })).not.toBeNull();
    // the price keeps its numbers and loses its chart; the score has its past and its chart
    expect(horizonText(part(found, '[data-price]')!, '24h', 'mid')).toBe(formatUsd(0.8));
    expect(part(found, '[data-price] [data-chart-stub]')).toBeNull();
    await waitFor(() => expect(part(found, '[data-score] [data-chart-stub]')).not.toBeNull());
  });

  it('has one line when both reads failed, and reads both again', async () => {
    const { asked } = await mount({ respond: (call) => (call.path.startsWith('/api/series') ? json({ error: 'internal' }, 500) : undefined) });
    const found = await card();
    await waitFor(() => expect(lost(found)).not.toBeNull());
    await waitFor(() => expect(part(found, '[data-score] [data-chart-stub]')).toBeNull());
    expect(found.querySelectorAll('[data-series-failed]').length).toBe(1);
    const before = asked().filter((path) => path.startsWith('/api/series')).length;
    fireEvent.click(within(lost(found)!).getByRole('button', { name: '다시 불러오기' }));
    await waitFor(() => expect(asked().filter((path) => path.startsWith('/api/series')).length).toBe(before + 2));
  });

  it('puts the past into the chart after a retry that succeeds, and takes the line away', async () => {
    let fail = true;
    await mount({ respond: (call) => (call.path === pricePath(GPU) ? (fail ? json({ error: 'internal' }, 500) : json(priceBody)) : undefined) });
    const found = await card();
    await waitFor(() => expect(lost(found)).not.toBeNull());
    fail = false;
    charts.line.length = 0;
    fireEvent.click(within(lost(found)!).getByRole('button', { name: '다시 불러오기' }));
    await waitFor(() => expect(lost(found)).toBeNull());
    await waitFor(() => expect(lineOf('가격')).toBeDefined());
    const rows = lineOf('가격')!['data'] as Array<Record<string, number | null>>;
    expect(rows.filter((row) => (row['t'] ?? 0) < G * 1000).length).toBeGreaterThan(10);
    expect(rows[0]?.['Spot 가격']).toBeCloseTo(0.72, 9);
  });

  it('says so in English', async () => {
    await mount({ lang: 'en', respond: (call) => (call.path === pricePath(GPU) ? json({ error: 'internal' }, 500) : undefined) });
    const found = await card();
    await waitFor(() => expect(lost(found)).not.toBeNull());
    expect(lost(found)!.textContent).toContain('The history of the last 14 days could not be loaded');
    expect(within(lost(found)!).getByRole('button', { name: 'Load again' })).not.toBeNull();
  });

  /** mounts a card whose price read is refused once the test lets it go, with the timers of the page in the hands of the test */
  async function refusedCard(first: Response) {
    let release: (response: Response) => void = () => undefined;
    const waiting = new Promise<Response>((resolve) => {
      release = resolve;
    });
    const state = { asks: 0 };
    await mount({
      respond: (call) => {
        if (call.path !== pricePath(GPU)) return undefined;
        state.asks += 1;
        return state.asks === 1 ? waiting : refused(7);
      },
    });
    const found = await card();
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: NOW * 1000 });
    release(first);
    await eventually(() => expect(lost(found)).not.toBeNull());
    return { found, state };
  }

  /** `waitFor` for a test that holds `setTimeout`: the one of the library ends on a timer of the page, which would never run here */
  async function eventually(check: () => void) {
    for (let turn = 0; turn < 200; turn += 1) {
      try {
        check();
        return;
      } catch {
        await act(async () => {
          await new Promise<void>((resolve) => setImmediate(resolve));
        });
      }
    }
    check();
  }

  /** lets the page's own time pass */
  const pass = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });

  it('asks once more by itself for a read that was refused, after the wait the answer names, and never a third time', async () => {
    const { found, state } = await refusedCard(refused(7));
    expect(lost(found)!.textContent).toContain('요청이 많아 지난 14일 이력을 불러오지 못했습니다');
    await pass(6_900);
    expect(state.asks).toBe(1);
    await pass(200);
    await eventually(() => expect(state.asks).toBe(2));
    // the second refusal stays on the card with the plain sentence: the read is not asked for in a loop
    await eventually(() => expect(lost(found)!.textContent).not.toContain('요청이 많아'));
    await pass(3_600_000);
    expect(state.asks).toBe(2);
    expect(lost(found)).not.toBeNull();
    expect(within(lost(found)!).getByRole('button', { name: '다시 불러오기' })).not.toBeNull();
  });

  it('waits 60 seconds when the refusal names no wait', async () => {
    const { state } = await refusedCard(refused());
    await pass(59_900);
    expect(state.asks).toBe(1);
    await pass(200);
    await eventually(() => expect(state.asks).toBe(2));
  });

  it('does not ask again by itself for a read that failed for another reason', async () => {
    const { found, state } = await refusedCard(json({ error: 'internal' }, 500));
    expect(lost(found)!.textContent).not.toContain('요청이 많아');
    await pass(3_600_000);
    expect(state.asks).toBe(1);
  });
});
