import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { act, type ReactNode } from 'react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { REGIONS, type InstanceCatalog, type ScoreConfigInfo, type SeriesResponse, type TypeStatus } from '@spot-monitor/shared';
import { directionColors } from '../../app/chartTheme.js';
import { resetBrowser, stubApi } from '../../testing/dom.js';
import { activeConfig, catalogOf, L40S, snapshotOf, spec, typeStatus } from '../../testing/status.js';

// The chart library draws nothing useful without a layout; what matters here is what the screen hands it.
const charts = vi.hoisted(() => [] as Array<Record<string, unknown>>);
vi.mock('ztd-charts', async (original) => ({
  ...(await original<typeof import('ztd-charts')>()),
  LineChart: (props: Record<string, unknown>) => {
    charts.push(props);
    return <div data-chart-stub="" aria-label={String(props['ariaLabel'])} />;
  },
  CandlestickChart: (props: Record<string, unknown>) => {
    charts.push(props);
    return <div data-chart-stub="" aria-label={String(props['ariaLabel'])} />;
  },
  DumbbellChart: (props: Record<string, unknown>) => {
    charts.push(props);
    return <div data-chart-stub="" aria-label={String(props['ariaLabel'])} />;
  },
}));

const A = REGIONS[0]!;
const B = REGIONS[1]!;
/** when the snapshots of these tests were collected: on the hour, so the hourly grid of the charts starts and ends on it */
const AT = 1_797_674_400;
const DAY = 86400;
const snapshotPath = (code: string) => `/api/snapshot/${code}`;
const pricePath = (code: string, type: string, days = 14) => `/api/series?kind=price&region=${code}&type=${type}&days=${days}`;
const scorePath = (code: string, config: string, days = 14) => `/api/series?kind=score&region=${code}&config=${encodeURIComponent(config)}&days=${days}`;
const error = (status: number, code: string) => () => new Response(JSON.stringify({ error: code }), { status, headers: { 'content-type': 'application/json' } });

// a score is asked for the region as a whole: the AZs carry none
const azA = { az: `${A.code}a`, azId: 'az-1', spot: 0.03, spotAt: AT - 2 * 3600, score: null, scoreAt: null, spot1d: 0.025, spot7d: 0.04 };
const azB = { az: `${A.code}b`, azId: 'az-2', spot: 0.04, spotAt: AT - 3 * DAY, score: null, scoreAt: null, spot1d: 0.04, spot7d: null };
const azC = { az: `${A.code}c`, azId: 'az-3', spot: null, spotAt: null, score: null, scoreAt: null };
const m7g = (more: Partial<TypeStatus> = {}) => typeStatus('m7g.large', [azB, azA, azC], { od: 0.1, interruption: 1, scoreConfigId: 'f:m7g', score: 8, scoreAt: AT - 600, ...more });
const familyConfig = activeConfig('family', ['m7g.large', 'm7g.xlarge', 'm7g.2xlarge']);

const catalog: InstanceCatalog = {
  ...catalogOf([spec('m7g.xlarge', 4, 16), spec('m7g.large', 2, 8), spec('m7g.medium', 1, 4), spec('g6e.xlarge', 4, 32, L40S), spec('c6g.large', 2, 4)]),
  regions: {
    [A.code]: { azs: {}, offerings: { 'm7g.large': ['az-1', 'az-2', 'az-3'], 'm7g.medium': ['az-1'], 'm7g.xlarge': ['az-1'], 'g6e.xlarge': ['az-1'] }, onDemand: {} },
    [B.code]: { azs: {}, offerings: { 'm7g.large': ['bz-1'], 'c6g.large': ['bz-1'] }, onDemand: {} },
  },
};

const priceSeries = (code = A.code, days = 14): SeriesResponse => ({
  kind: 'price',
  region: code,
  type: 'm7g.large',
  days,
  series: [
    { az: `${code}a`, azId: 'az-1', points: [[AT - 20 * DAY, 0.028], [AT - DAY, 0.03]] },
    { az: `${code}b`, azId: 'az-2', points: [[AT - 3 * DAY, 0.04]] },
    { az: `${code}c`, azId: 'az-3', points: [] },
  ],
});
const scoreSeries = (code = A.code, days = 14): SeriesResponse => ({
  kind: 'score',
  region: code,
  config: 'f:m7g',
  days,
  // one line for the region
  series: [{ az: code, azId: 'region', points: [[AT - 5 * DAY, 7], [AT - DAY, 8]] }],
});
const emptySeries = (kind: 'price' | 'score'): SeriesResponse =>
  kind === 'price'
    ? { kind, region: A.code, type: 'm7g.large', days: 14, series: [{ az: `${A.code}a`, azId: 'az-1', points: [] }, { az: `${A.code}b`, azId: 'az-2', points: [] }] }
    : { kind, region: A.code, config: 'f:m7g', days: 14, series: [{ az: A.code, azId: 'region', points: [] }] };

const one = (code: string, type: string, spot: number, more: Partial<TypeStatus> = {}) =>
  typeStatus(type, [{ az: `${code}a`, azId: `${code}-1`, spot, spotAt: AT - 60, score: null, scoreAt: null }], { od: 0.1, ...more });

function answers(configs: Record<string, ScoreConfigInfo> = { 'f:m7g': familyConfig }, type: TypeStatus = m7g()): Record<string, unknown> {
  const all: Record<string, unknown> = {
    [snapshotPath(A.code)]: snapshotOf(A.code, [one(A.code, 'g6e.xlarge', 0.9), type, one(A.code, 'm7g.medium', 0.015), one(A.code, 'm7g.xlarge', 0.06)], configs, AT),
    [snapshotPath(B.code)]: snapshotOf(
      B.code,
      [one(B.code, 'c6g.large', 0.02), typeStatus('m7g.large', [{ az: `${B.code}a`, azId: 'bz-1', spot: 0.05, spotAt: AT - 60, score: null, scoreAt: null, spot1d: 0.04 }], { od: 0.1 })],
      {},
      AT,
    ),
    [pricePath(B.code, 'm7g.large')]: { ...priceSeries(B.code), series: [{ az: `${B.code}a`, azId: 'bz-1', points: [[AT - DAY, 0.05]] }] },
    [pricePath(B.code, 'm7g.large', 90)]: { ...priceSeries(B.code, 90), series: [{ az: `${B.code}a`, azId: 'bz-1', points: [[AT - DAY, 0.05]] }] },
  };
  // the other regions answer with an empty list: they offer none of these types
  for (const region of REGIONS.slice(2)) all[snapshotPath(region.code)] = snapshotOf(region.code, [], {}, AT);
  for (const days of [7, 14, 30, 90]) {
    all[pricePath(A.code, 'm7g.large', days)] = priceSeries(A.code, days);
    all[scorePath(A.code, 'f:m7g', days)] = scoreSeries(A.code, days);
  }
  return all;
}

/** the clock of these tests: five minutes after the collection */
const NOW = AT + 300;
const snapshotA = () => snapshotOf(A.code, [m7g()], { 'f:m7g': familyConfig }, AT);

const flush = async () => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
};

interface MountOptions {
  type?: string;
  /** the address; default: the type opened on the first region */
  url?: string;
  compact?: boolean;
  /** the types of the watchlist kept in this browser */
  watched?: string[];
  lang?: 'en';
}

async function mount(more: Record<string, unknown> = {}, options: MountOptions = {}, base = answers()) {
  vi.resetModules();
  const type = options.type ?? 'm7g.large';
  resetBrowser(options.url ?? `/?open=${type}`);
  if (options.watched) localStorage.setItem('sm.watch', JSON.stringify(options.watched));
  if (options.lang) localStorage.setItem('sm.lang', options.lang);
  charts.length = 0;
  const asked = stubApi({ ...base, ...more });
  const { useRoute } = await import('../../app/router.js');
  const { parseFilters } = await import('../status/filters.js');
  const { TypeView } = await import('./TypeView.js');
  // the address says which type is open, as on the real screen
  function Host() {
    const { query } = useRoute();
    const filters = parseFilters(query);
    return filters.open ? <TypeView type={filters.open} catalog={catalog} filters={filters} compact={options.compact ?? false} /> : <p data-closed="">closed</p>;
  }
  const view = render(<Host />);
  // the snapshots answer, then the series that need the snapshot
  await flush();
  await flush();
  return { ...view, asked };
}

const view = () => {
  const found = document.querySelector<HTMLElement>('[data-view="type"]');
  if (!found) throw new Error('the type screen is not open');
  return found;
};
const closed = () => document.querySelector('[data-closed]') != null;
const quote = () => view().querySelector<HTMLElement>('[data-quote]')!;
const section = (name: string) => {
  const found = screen.getByRole('heading', { name }).closest('section');
  if (!found) throw new Error(`no section under the heading ${name}`);
  return found;
};
/** one figure of the quote, by its name: what stands under the name */
const stat = (name: string) => [...quote().querySelectorAll('dt')].find((dt) => dt.textContent === name)?.parentElement?.querySelector('dd')?.textContent ?? null;
/** one collection time, by its name: the name and what stands next to it */
const fact = (name: string) => [...view().querySelectorAll('[data-collected] dt')].find((dt) => dt.textContent === name)?.parentElement?.textContent ?? null;
const azRows = () => [...screen.getByRole('table', { name: 'AZ별 현황' }).querySelectorAll<HTMLElement>('tbody tr[data-az]')];
/** the line of a region in the comparison, by its short code, as in the comparison of the status screen */
const regionRow = (short: string) => view().querySelector<HTMLElement>(`[data-panel="type-regions"] tr[data-region="${short}"]`)!;
const cell = (row: HTMLElement, col: string) => row.querySelector(`[data-col="${col}"]`)?.textContent;
const gauge = (period: '7d' | '90d') => view().querySelector<HTMLElement>(`[data-gauge="${period}"]`)!;
const rail = () => view().querySelector<HTMLElement>('nav[data-rail]')!;
const railTypes = () => [...rail().querySelectorAll<HTMLElement>('li[data-type]')].map((li) => li.dataset['type']);
const regionTabs = () => within(view()).getByRole('radiogroup', { name: '리전' });
/** the last properties the screen gave the chart of a kind, found by its accessible name */
const chartOf = (word: string) => [...charts].reverse().find((props) => String(props['ariaLabel']).includes(word));

beforeAll(() => void vi.useFakeTimers());
afterAll(() => void vi.useRealTimers());
beforeAll(() => void vi.setSystemTime((AT + 300) * 1000));
afterEach(() => {
  cleanup();
  vi.setSystemTime((AT + 300) * 1000);
  vi.unstubAllGlobals();
});

describe('TypeView quote', () => {
  it('names the type, its class and its size, and takes the focus at its heading', async () => {
    await mount();
    const heading = within(view()).getByRole('heading', { level: 2, name: 'm7g.large' });
    expect(heading.getAttribute('tabindex')).toBe('-1');
    expect(document.activeElement).toBe(heading);
    expect(quote().textContent).toContain('범용');
    expect(quote().textContent).toContain('x86_64');
    expect(stat('vCPU')).toBe('2');
    expect(stat('메모리(GiB)')).toBe('8');
  });

  it('shows the lowest price large, with its AZ and its change over 24 hours and 7 days', async () => {
    await mount();
    expect(quote().querySelector('[data-price]')?.textContent).toBe('0.0300');
    expect(quote().textContent).toContain('시간당 USD');
    expect(quote().textContent).toContain(`${A.code}a`);
    // 0.03 against the lowest of 24 hours earlier (0.025) and of 7 days earlier (0.04)
    const day = quote().querySelector('[data-change="1d"]')!;
    expect(day.textContent).toContain('+20.00%');
    expect(day.textContent).toContain('24시간');
    expect(day.querySelector('[data-dir]')?.getAttribute('data-dir')).toBe('up');
    const week = quote().querySelector('[data-change="7d"]')!;
    expect(week.textContent).toContain('\u221225.00%');
    expect(week.textContent).toContain('7일');
    expect(week.querySelector('[data-dir]')?.getAttribute('data-dir')).toBe('down');
  });

  it('shows the On-Demand price, the discount, the score and the interruption range', async () => {
    await mount();
    expect(stat('On-Demand 가격')).toBe('0.1000');
    expect(stat('할인')).toBe('70%');
    expect(stat('계열 점수')).toBe('8');
    expect(stat('중단 빈도')).toBe('5-10%');
  });

  it('reads the score of a snapshot made before region scores from its AZs, the highest of them', async () => {
    const azs = [
      { ...azA, score: 6, scoreAt: AT - 600 },
      { ...azB, score: 8, scoreAt: AT - 600 },
    ];
    await mount({}, {}, answers({ 'f:m7g': familyConfig }, typeStatus('m7g.large', azs, { od: 0.1, scoreConfigId: 'f:m7g' })));
    expect(stat('계열 점수')).toBe('8');
  });

  it("shows '-' with the reason, and not 0%, for a change from a snapshot without the earlier prices", async () => {
    const old = typeStatus('m7g.large', [{ az: `${A.code}a`, azId: 'az-1', spot: 0.03, spotAt: AT - 60, score: 8, scoreAt: AT - 600 }], { od: 0.1, scoreConfigId: 'f:m7g' });
    await mount({}, {}, answers({ 'f:m7g': familyConfig }, old));
    for (const period of ['1d', '7d']) {
      const change = quote().querySelector(`[data-change="${period}"]`)!;
      expect(change.textContent).toContain('-');
      expect(change.textContent).not.toContain('0.00%');
      expect(change.querySelector('[title]')?.getAttribute('title')).toBe('비교할 이전 가격이 없습니다');
    }
  });

  it('names the GPU of a GPU type', async () => {
    await mount({}, { type: 'g6e.xlarge' });
    expect(quote().textContent).toContain('가속 컴퓨팅');
    expect(stat('GPU')).toContain('L40S');
  });

  it('puts the type on the watchlist with the star beside its name, and takes it off again', async () => {
    await mount();
    const star = within(quote()).getByRole('button', { name: 'm7g.large 관심 타입에 추가' });
    expect(star.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(star);
    expect(JSON.parse(localStorage.getItem('sm.watch') ?? '[]')).toEqual(['m7g.large']);
    expect(within(quote()).getByRole('button', { name: 'm7g.large 관심 타입에서 삭제' }).getAttribute('aria-pressed')).toBe('true');
    expect(closed()).toBe(false);
  });
});

describe('TypeView range gauges', () => {
  const series = (points: Array<[number, number]>): SeriesResponse => ({
    kind: 'price',
    region: A.code,
    type: 'm7g.large',
    days: 90,
    series: [{ az: `${A.code}a`, azId: 'az-1', points }],
  });

  it('places the price in the range of the last 7 days and of the last 90, from one 90-day history', async () => {
    const { asked } = await mount({ [pricePath(A.code, 'm7g.large', 90)]: series([[AT - 60 * DAY, 0.02], [AT - 30 * DAY, 0.05], [AT - 5 * DAY, 0.03]]) });
    // 7 days: 0.05 was in effect at the start, then 0.03
    expect(gauge('7d').textContent).toContain('7일 범위');
    expect(gauge('7d').querySelector('[data-end="low"]')?.textContent).toBe('0.0300');
    expect(gauge('7d').querySelector('[data-end="high"]')?.textContent).toBe('0.0500');
    expect(gauge('7d').querySelector('[data-pos]')?.getAttribute('data-pos')).toBe('0');
    expect(gauge('90d').textContent).toContain('90일 범위');
    expect(gauge('90d').querySelector('[data-end="low"]')?.textContent).toBe('0.0200');
    expect(gauge('90d').querySelector('[data-end="high"]')?.textContent).toBe('0.0500');
    expect(gauge('90d').querySelector('[data-pos]')?.getAttribute('data-pos')).toBe('33');
    expect(asked.filter((path) => path === pricePath(A.code, 'm7g.large', 90)).length).toBe(1);
    expect(asked).not.toContain(pricePath(A.code, 'm7g.large', 7));
  });

  it("shows '-' when the lowest and the highest are the same, and when there is no history", async () => {
    await mount({ [pricePath(A.code, 'm7g.large', 90)]: series([[AT - 60 * DAY, 0.03]]) });
    for (const period of ['7d', '90d'] as const) {
      expect(gauge(period).querySelector('[data-empty]')?.textContent).toBe('-');
      expect(gauge(period).querySelector('[data-pos]')).toBeNull();
    }
    cleanup();
    await mount({ [pricePath(A.code, 'm7g.large', 90)]: series([]) });
    expect(gauge('7d').querySelector('[data-empty]')?.getAttribute('title')).toBe('범위를 계산할 가격 변화가 없습니다');
    expect(gauge('90d').querySelector('[data-empty]')).not.toBeNull();
  });

  it("shows '-' and keeps the rest of the screen when the history does not load", async () => {
    await mount({ [pricePath(A.code, 'm7g.large', 90)]: error(500, 'internal') });
    expect(gauge('7d').querySelector('[data-empty]')).not.toBeNull();
    expect(gauge('90d').querySelector('[data-empty]')).not.toBeNull();
    expect(quote().querySelector('[data-price]')?.textContent).toBe('0.0300');
    expect(azRows().length).toBe(3);
  });
});

describe('TypeView AZ table', () => {
  it('shows one row per AZ of the region with its price, the age of that price and its change, the cheapest first', async () => {
    await mount();
    const rows = azRows();
    expect(rows.map((row) => row.dataset['az'])).toEqual([`${A.code}a`, `${A.code}b`, `${A.code}c`]);
    const first = rows[0]!;
    expect(cell(first, 'az')).toContain(`${A.code}a`);
    expect(cell(first, 'az')).toContain('az-1');
    expect(cell(first, 'spot')).toBe('0.0300');
    expect(cell(first, 'change')).toBe('+20.00%');
    expect(cell(first, 'spotAt')).toBe('2시간 전');
    expect(cell(rows[1]!, 'spotAt')).toBe('3일 전');
    expect(cell(rows[1]!, 'change')).toBe('0.00%');
  });

  it('has no score column: a score is asked for the region, not for an AZ', async () => {
    await mount();
    const table = screen.getByRole('table', { name: 'AZ별 현황' });
    expect(table.querySelectorAll('thead th').length).toBe(3);
    expect(table.querySelector('[data-col="score"], [data-col="scoreAt"]')).toBeNull();
  });

  it('sorts the AZs by price, the lowest first, and an AZ without a price last', async () => {
    const swapped = m7g({ azs: [azC, { ...azA, spot: 0.05 }, azB] });
    await mount({}, {}, answers({ 'f:m7g': familyConfig }, swapped));
    expect(azRows().map((row) => row.dataset['az'])).toEqual([`${A.code}b`, `${A.code}a`, `${A.code}c`]);
  });

  it('shows the change of each AZ over the period of the address', async () => {
    await mount({}, { url: '/?open=m7g.large&chg=7d' });
    const [a, b] = azRows();
    expect(cell(a!, 'change')).toBe('\u221225.00%');
    // this AZ had no price 7 days earlier
    expect(cell(b!, 'change')).toBe('-');
    const head = screen.getByRole('table', { name: 'AZ별 현황' }).querySelector<HTMLElement>('thead tr')!;
    expect(cell(head, 'change')).toBe('7일 변동');
  });

  it('names the second line of a cell in one word under the column name, so the table fits a narrow column', async () => {
    await mount();
    const head = screen.getByRole('table', { name: 'AZ별 현황' }).querySelector<HTMLElement>('thead tr')!;
    expect(cell(head, 'spot')).toBe('Spot 가격');
    expect(cell(head, 'spotAt')).toBe('변경');
    expect(cell(head, 'change')).toBe('24시간 변동');
  });

  it('marks the cheapest AZ in words', async () => {
    await mount();
    const [a, b] = azRows();
    expect(cell(a!, 'az')).toContain('최저가');
    expect(cell(b!, 'az')).not.toContain('최저가');
  });

  it('shows a value that was not collected as - with the reason, never as a broken number', async () => {
    await mount();
    const row = azRows()[2]!;
    for (const col of ['spot', 'change', 'spotAt']) expect(cell(row, col), col).toBe('-');
    expect(row.querySelector('[data-col="spot"]')?.getAttribute('title')).toBe('수집한 Spot 가격이 없습니다');
    expect(view().textContent).not.toMatch(/NaN|undefined|null/);
  });
});

describe('TypeView collection times', () => {
  it('shows how old each collection of the region is', async () => {
    await mount();
    expect(fact('가격 수집')).toBe('가격 수집5분 전');
    expect(fact('점수 수집')).toBe('점수 수집5분 전');
    expect(view().querySelector('[data-collected]')?.textContent).not.toContain('수집 지연');
  });

  it('says that the collection is late once the prices are older than 30 minutes', async () => {
    vi.setSystemTime((AT + 1801) * 1000);
    await mount();
    expect(fact('가격 수집')).toContain('수집 지연');
  });

  it('shows when the interruption data and the On-Demand prices were collected', async () => {
    await mount({ [snapshotPath(A.code)]: { ...snapshotA(), advisorAt: AT - 2 * 3600, catalogAt: AT - 5 * 3600 } });
    expect(fact('중단 빈도 수집')).toBe('중단 빈도 수집2시간 전');
    expect(fact('On-Demand 가격 수집')).toBe('On-Demand 가격 수집5시간 전');
  });

  it('leaves them unmarked up to three runs of their collection, 18 hours and 3 days', async () => {
    await mount({ [snapshotPath(A.code)]: { ...snapshotA(), advisorAt: NOW - 18 * 3600, catalogAt: NOW - 3 * DAY } });
    expect(fact('중단 빈도 수집')).not.toContain('수집 지연');
    expect(fact('On-Demand 가격 수집')).not.toContain('수집 지연');
  });

  it('says that their collection is late after that', async () => {
    await mount({ [snapshotPath(A.code)]: { ...snapshotA(), advisorAt: NOW - 18 * 3600 - 1, catalogAt: NOW - 3 * DAY - 1 } });
    expect(fact('중단 빈도 수집')).toBe('중단 빈도 수집18시간 전 수집 지연');
    expect(fact('On-Demand 가격 수집')).toBe('On-Demand 가격 수집3일 전 수집 지연');
    expect(fact('가격 수집')).toBe('가격 수집5분 전');
  });

  it('shows - without a mark for interruption data that was never collected', async () => {
    await mount({ [snapshotPath(A.code)]: { ...snapshotA(), advisorAt: null } });
    expect(fact('중단 빈도 수집')).toBe('중단 빈도 수집-');
  });
});

describe('TypeView histories', () => {
  it('asks for 14 days of history first, and for the period a button names', async () => {
    const { asked } = await mount();
    const period = screen.getByRole('radiogroup', { name: '기간' });
    expect(within(period).getAllByRole('radio').map((radio) => radio.parentElement?.textContent)).toEqual(['7일', '14일', '30일', '90일']);
    expect((within(period).getByRole('radio', { name: '14일' }) as HTMLInputElement).checked).toBe(true);
    expect(asked).toContain(pricePath(A.code, 'm7g.large', 14));
    expect(asked).toContain(scorePath(A.code, 'f:m7g', 14));

    for (const days of [7, 30, 90]) {
      fireEvent.click(within(period).getByRole('radio', { name: `${days}일` }));
      await flush();
      expect(asked).toContain(pricePath(A.code, 'm7g.large', days));
      expect(asked).toContain(scorePath(A.code, 'f:m7g', days));
    }
  });

  it('draws the prices of every AZ as steps on one time grid, with a range to drag', async () => {
    await mount();
    const chart = chartOf('가격 이력');
    expect(chart).toMatchObject({ x: 't', y: 'v', series: 'az', xType: 'date', curve: 'step', brush: true });
    const rows = chart?.['data'] as Array<{ t: number; az: string; v: number }>;
    expect([...new Set(rows.map((row) => row.az))]).toEqual(['a', 'b']);
    const times = (name: string) => rows.filter((row) => row.az === name).map((row) => row.t);
    // 14 days read every hour, ending at the collection time
    expect(times('a').length).toBe(14 * 24 + 1);
    expect(times('a').at(-1)).toBe(AT * 1000);
    expect(times('a')[0]).toBe((AT - 14 * DAY) * 1000);
    // b has its first point three days before the collection
    expect(times('b')[0]).toBe((AT - 3 * DAY) * 1000);
    expect(rows.find((row) => row.az === 'a')?.v).toBe(0.028);
    expect(rows.filter((row) => row.az === 'a').at(-1)?.v).toBe(0.03);
  });

  it('names the time of a reading and the value of every AZ in the tooltip', async () => {
    await mount();
    const tooltip = chartOf('가격 이력')?.['tooltip'] as (event: { key: string }) => ReactNode;
    const tip = render(<>{tooltip({ key: String((AT - 2 * DAY) * 1000) })}</>).container;
    // the chart library alone would give the day without the hour
    expect(tip.textContent).toMatch(/12월 17일 \d\d:00/);
    expect([...tip.querySelectorAll('[data-az]')].map((row) => row.textContent)).toEqual(['b0.0400', 'a0.0280']);
    expect(tip.querySelector('[data-az="a"]')?.hasAttribute('data-highlight')).toBe(true);
  });

  it('highlights the cheapest AZ in the price chart until another one is chosen', async () => {
    await mount();
    expect(chartOf('가격 이력')?.['highlight']).toBe('a');
    fireEvent.click(within(screen.getByRole('radiogroup', { name: '강조할 AZ' })).getByRole('radio', { name: `${A.code}b` }));
    expect(chartOf('가격 이력')?.['highlight']).toBe('b');
  });

  it('draws the score of the region as one line named in words, whichever AZ is chosen', async () => {
    await mount();
    const chart = chartOf('placement score');
    expect(chart).toMatchObject({ series: 'az', curve: 'step', brush: false, yDomain: [1, 10], highlight: '리전 점수' });
    expect(String(chart?.['ariaLabel'])).toBe(`${A.code} m7g.large의 리전 placement score 이력, 최근 14일`);
    const rows = chart?.['data'] as Array<{ t: number; az: string; v: number }>;
    expect([...new Set(rows.map((row) => row.az))]).toEqual(['리전 점수']);
    expect(rows.at(-1)).toMatchObject({ t: AT * 1000, v: 8 });

    fireEvent.click(within(screen.getByRole('radiogroup', { name: '강조할 AZ' })).getByRole('radio', { name: `${A.code}b` }));
    expect(chartOf('placement score')?.['highlight']).toBe('리전 점수');
  });

  it('names the line and its value in the tooltip of the score chart', async () => {
    await mount();
    const tooltip = chartOf('placement score')?.['tooltip'] as (event: { key: string }) => ReactNode;
    const tip = render(<>{tooltip({ key: String((AT - 2 * DAY) * 1000) })}</>).container;
    expect([...tip.querySelectorAll('[data-az]')].map((row) => row.textContent)).toEqual(['리전 점수7']);
  });

  it('says how old the score of the type is next to what it was asked for', async () => {
    await mount();
    const age = section('점수 이력').querySelector('[data-score-at]');
    expect(age?.textContent).toBe('수집 15분 전');
    cleanup();

    // a type without a collected score has no age to show
    await mount({}, {}, answers({ 'f:m7g': familyConfig }, m7g({ score: null, scoreAt: null })));
    expect(section('점수 이력').querySelector('[data-score-at]')).toBeNull();
  });

  it('lists the change of every AZ for a range dragged on the price chart', async () => {
    await mount();
    expect(section('가격 이력').querySelector('[data-range]')).toBeNull();
    const rows = chartOf('가격 이력')?.['data'] as Array<{ t: number; az: string }>;
    const times = [...new Set(rows.map((row) => row.t))].sort((x, y) => x - y);
    const from = times.indexOf((AT - 2 * DAY) * 1000);
    const onBrush = chartOf('가격 이력')?.['onBrush'] as (range: unknown) => void;
    act(() => onBrush({ from, to: times.length - 1, fromKey: '', toKey: '', fromLabel: '12월 17일', toLabel: '12월 19일' }));

    const range = section('가격 이력').querySelector('[data-range]');
    expect(range?.textContent).toContain('12월 17일');
    expect(range?.textContent).toContain('12월 19일');
    const line = (name: string) => range?.querySelector(`tr[data-az="${name}"]`)?.textContent ?? '';
    expect(line('a')).toContain('0.0280');
    expect(line('a')).toContain('0.0300');
    expect(line('a')).toContain('+7.1%');
    expect(line('b')).toContain('0.0%');

    act(() => onBrush(null));
    expect(section('가격 이력').querySelector('[data-range]')).toBeNull();
  });

  it('says that there is no history instead of drawing an empty chart', async () => {
    await mount({ [pricePath(A.code, 'm7g.large')]: emptySeries('price'), [scorePath(A.code, 'f:m7g')]: emptySeries('score') });
    expect(section('가격 이력').textContent).toContain('이 기간에 수집한 이력이 없습니다');
    expect(section('점수 이력').textContent).toContain('이 기간에 수집한 이력이 없습니다');
    // no chart of a history; the comparison of the regions is drawn from the snapshots
    expect(chartOf('이력')).toBeUndefined();
  });

  it('keeps the AZ table and offers another try when the history does not load', async () => {
    const { asked } = await mount({ [pricePath(A.code, 'm7g.large')]: error(500, 'internal') });
    expect(section('가격 이력').textContent).toContain('이력을 불러오지 못했습니다');
    expect(azRows().length).toBe(3);
    expect(chartOf('placement score')).toBeDefined();
    fireEvent.click(within(section('가격 이력')).getByRole('button', { name: '다시 시도' }));
    await flush();
    expect(asked.filter((path) => path === pricePath(A.code, 'm7g.large')).length).toBe(2);
  });

  it('names the sizes a family score was asked for', async () => {
    await mount();
    expect(section('점수 이력').textContent).toContain('계열 점수(m7g large~2xlarge 기준)');
  });

  it('gives the reason when the score of a type is not collected, and asks for no score history', async () => {
    const skipped: ScoreConfigInfo = { kind: 'family', types: ['m7g.large'], state: 'skipped', reason: 'fewer-than-3-sizes' };
    const first = await mount({}, {}, answers({ 'f:m7g': skipped }));
    expect(section('점수 이력').textContent).toContain('점수 수집 안 함');
    expect(section('점수 이력').textContent).toContain('Spot을 지원하는 크기가 3개 미만인 계열입니다');
    expect(first.asked.some((path) => path.includes('kind=score'))).toBe(false);
    // the quote says the same in place of a number
    expect(stat('계열 점수')).toBe('점수 수집 안 함');
    cleanup();

    const pending: ScoreConfigInfo = { kind: 'family', types: ['m7g.large', 'm7g.xlarge', 'm7g.2xlarge'], state: 'pending', reason: null };
    await mount({}, {}, answers({ 'f:m7g': pending }));
    expect(section('점수 이력').textContent).toContain('수집 대기');
    expect(section('점수 이력').textContent).toContain('placement score 요청 구성에 아직 추가되지 않았습니다');
    cleanup();

    const limit: ScoreConfigInfo = { kind: 'family', types: ['m7g.large'], state: 'skipped', reason: 'limit' };
    await mount({}, {}, answers({ 'f:m7g': limit }));
    expect(section('점수 이력').textContent).toContain('요청 구성 한도 때문에 수집하지 않습니다');
    cleanup();

    const absent = await mount({}, {}, answers({}, m7g({ scoreConfigId: null })));
    expect(section('점수 이력').textContent).toContain('점수 수집 안 함');
    expect(absent.asked.some((path) => path.includes('kind=score'))).toBe(false);
  });
});

describe('TypeView candle view', () => {
  interface CandleRow {
    t: number;
    open: number;
    high: number;
    low: number;
    close: number;
  }
  const viewTabs = () => within(view()).getByRole('radiogroup', { name: '보기' });
  const showCandles = () => fireEvent.click(within(viewTabs()).getByRole('radio', { name: '캔들' }));
  const period = (days: number) => fireEvent.click(within(screen.getByRole('radiogroup', { name: '기간' })).getByRole('radio', { name: `${days}일` }));
  const candleRows = () => chartOf('캔들')?.['data'] as CandleRow[];

  it('starts on the line chart and offers the candles as a choice that is not kept in the address', async () => {
    await mount();
    expect(within(viewTabs()).getAllByRole('radio').map((radio) => radio.parentElement?.textContent)).toEqual(['선', '캔들']);
    expect((within(viewTabs()).getByRole('radio', { name: '선' }) as HTMLInputElement).checked).toBe(true);
    expect(view().querySelector('input[name$="-view"]')).not.toBeNull();
    expect(view().querySelector('[data-chart="price"]')).not.toBeNull();
    expect(view().querySelector('[data-chart="candle"]')).toBeNull();
    showCandles();
    expect((within(viewTabs()).getByRole('radio', { name: '캔들' }) as HTMLInputElement).checked).toBe(true);
    expect(location.search).toBe('?open=m7g.large');
  });

  it('draws the days of the highlighted AZ as candles in place of the line chart', async () => {
    await mount();
    showCandles();
    expect(view().querySelector('[data-chart="candle"]')).not.toBeNull();
    expect(view().querySelector('[data-chart="price"]')).toBeNull();
    // the score history stays
    expect(view().querySelector('[data-chart="score"]')).not.toBeNull();
    const chart = chartOf('캔들');
    // the colors of a rise and a fall of the theme on screen
    const colors = directionColors(document.documentElement.dataset['theme'] === 'dark' ? 'dark' : 'light');
    expect(chart).toMatchObject({ x: 't', open: 'open', high: 'high', low: 'low', close: 'close', height: 240, animate: false, upColor: colors.up, downColor: colors.down });
    expect(String(chart?.['ariaLabel'])).toBe(`${A.code}a m7g.large의 하루 단위 가격 캔들, 최근 14일`);
    // 14 days that end at the collection: 0.028 at the start, 0.03 since the day before the end
    const rows = candleRows();
    expect(rows.length).toBeGreaterThanOrEqual(14);
    expect(rows.length).toBeLessThanOrEqual(15);
    expect(rows.map((row) => row.t)).toEqual([...rows.map((row) => row.t)].sort((x, y) => x - y));
    expect(rows[0]).toEqual({ t: rows[0]!.t, open: 0.028, high: 0.028, low: 0.028, close: 0.028 });
    expect(rows.at(-1)?.close).toBe(0.03);
    expect(Math.min(...rows.map((row) => row.low))).toBe(0.028);
    expect(Math.max(...rows.map((row) => row.high))).toBe(0.03);
    // the table of a dragged range belongs to the line chart
    expect(section('가격 이력').querySelector('[data-range]')).toBeNull();
  });

  it('draws the whole days of the period and the day of the collection, each as a candle of its own however narrow the screen', async () => {
    await mount();
    showCandles();
    // 14 days back from 10:00 cut a day in two: its 13 whole days and the day of the collection are drawn
    expect(candleRows().length).toBe(14);
    // left alone, the chart joins candles that are many for its width: a candle would be two days and an average twice its days
    expect(chartOf('캔들')?.['maxCandles']).toBe(14);
  });

  it('names the highlighted AZ under the candles, and follows the choice', async () => {
    await mount();
    showCandles();
    expect(section('가격 이력').textContent).toContain(`${A.code}a의 하루 단위 가격입니다`);
    fireEvent.click(within(screen.getByRole('radiogroup', { name: '강조할 AZ' })).getByRole('radio', { name: `${A.code}b` }));
    expect(section('가격 이력').textContent).toContain(`${A.code}b의 하루 단위 가격입니다`);
    expect(section('가격 이력').textContent).not.toContain(`${A.code}a의`);
    expect(String(chartOf('캔들')?.['ariaLabel'])).toContain(`${A.code}b`);
    // b has had one price since three days before the collection
    const rows = candleRows();
    expect(rows.length).toBeGreaterThanOrEqual(3);
    expect(rows.every((row) => row.open === 0.04 && row.high === 0.04 && row.low === 0.04 && row.close === 0.04)).toBe(true);
  });

  it('adds moving averages of the close for 30 and 90 days, only those the candles are enough for, and names them', async () => {
    const long: SeriesResponse = { ...priceSeries(A.code, 90), series: [{ az: `${A.code}a`, azId: 'az-1', points: [[AT - 60 * DAY, 0.028], [AT - DAY, 0.03]] }] };
    await mount({ [pricePath(A.code, 'm7g.large', 90)]: long });
    showCandles();
    expect(chartOf('캔들')?.['ma']).toBeUndefined();
    expect(section('가격 이력').textContent).not.toContain('이동 평균');

    period(30);
    await flush();
    expect(chartOf('캔들')?.['ma']).toEqual([7]);
    expect(section('가격 이력').textContent).toContain('선은 종가의 이동 평균입니다(7일)');

    period(90);
    await flush();
    expect(candleRows().length).toBeGreaterThan(30);
    expect(chartOf('캔들')?.['ma']).toEqual([7, 30]);
    expect(section('가격 이력').textContent).toContain('선은 종가의 이동 평균입니다(7일, 30일)');

    period(7);
    await flush();
    expect(chartOf('캔들')?.['ma']).toBeUndefined();
  });

  it('leaves out an average that is longer than the history', async () => {
    // the history of 90 days begins 20 days before the collection
    await mount();
    showCandles();
    period(90);
    await flush();
    expect(candleRows().length).toBeLessThan(30);
    expect(chartOf('캔들')?.['ma']).toEqual([7]);
    expect(section('가격 이력').textContent).toContain('선은 종가의 이동 평균입니다(7일)');
  });

  it('says why instead of drawing candles when the history is shorter than two days', async () => {
    const short: SeriesResponse = { ...priceSeries(), series: [{ az: `${A.code}a`, azId: 'az-1', points: [[AT - 3600, 0.03]] }] };
    await mount({ [pricePath(A.code, 'm7g.large')]: short });
    showCandles();
    expect(section('가격 이력').textContent).toContain('캔들을 표시할 이력이 이틀 미만입니다');
    expect(view().querySelector('[data-chart="candle"]')).toBeNull();
    expect(chartOf('캔들')).toBeUndefined();
    expect(section('가격 이력').textContent).not.toContain('하루 단위 가격입니다');
  });

  it('offers another try when the history does not load', async () => {
    const { asked } = await mount({ [pricePath(A.code, 'm7g.large')]: error(500, 'internal') });
    showCandles();
    // a history that failed is asked for again when a chart of it appears
    await flush();
    expect(section('가격 이력').textContent).toContain('이력을 불러오지 못했습니다');
    expect(chartOf('캔들')).toBeUndefined();
    const before = asked.filter((path) => path === pricePath(A.code, 'm7g.large')).length;
    fireEvent.click(within(section('가격 이력')).getByRole('button', { name: '다시 시도' }));
    await flush();
    expect(asked.filter((path) => path === pricePath(A.code, 'm7g.large')).length).toBe(before + 1);
  });

  it('reads in English', async () => {
    await mount({}, { lang: 'en' });
    fireEvent.click(within(within(view()).getByRole('radiogroup', { name: 'View' })).getByRole('radio', { name: 'Candles' }));
    fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Period' })).getByRole('radio', { name: '30 days' }));
    await flush();
    expect(view().querySelector('[data-chart="candle"]')).not.toBeNull();
    expect(view().textContent).toContain(`Daily prices of ${A.code}a`);
    expect(view().textContent).not.toMatch(/[\u3131-\uD79D]/);
    for (const node of view().querySelectorAll('[title], [aria-label]')) {
      for (const name of ['title', 'aria-label']) expect(node.getAttribute(name) ?? '').not.toMatch(/[\u3131-\uD79D]/);
    }
  });
});

describe('TypeView regions', () => {
  it('shows the region of the address and changes it, in the address, with the tabs', async () => {
    const { asked } = await mount();
    expect(within(regionTabs()).getAllByRole('radio').length).toBe(REGIONS.length);
    expect((within(regionTabs()).getByRole('radio', { name: new RegExp(`^${A.short.toUpperCase()}\\b`) }) as HTMLInputElement).checked).toBe(true);
    expect(azRows().length).toBe(3);

    fireEvent.click(within(regionTabs()).getByRole('radio', { name: new RegExp(`^${B.short.toUpperCase()}\\b`) }));
    await flush();
    await flush();
    expect(new URLSearchParams(location.search).get('region')).toBe(B.short);
    expect(new URLSearchParams(location.search).get('open')).toBe('m7g.large');
    expect(azRows().map((row) => row.dataset['az'])).toEqual([`${B.code}a`]);
    expect(quote().querySelector('[data-price]')?.textContent).toBe('0.0500');
    expect(asked).toContain(pricePath(B.code, 'm7g.large'));
  });

  it('opens on the first region that offers the type when the address compares the regions', async () => {
    await mount({}, { type: 'c6g.large', url: '/?open=c6g.large&region=all' });
    expect((within(regionTabs()).getByRole('radio', { name: new RegExp(`^${B.short.toUpperCase()}\\b`) }) as HTMLInputElement).checked).toBe(true);
    expect(quote().querySelector('[data-price]')?.textContent).toBe('0.0200');
  });

  it('lists the price, the change and the score of the type in every region, and marks the one on screen', async () => {
    await mount();
    const table = view().querySelector('[data-panel="type-regions"]')!;
    expect([...table.querySelectorAll('tbody tr[data-region]')].map((row) => (row as HTMLElement).dataset['region'])).toEqual(REGIONS.map((region) => region.short));
    expect(cell(regionRow(A.short), 'spot')).toBe('0.0300');
    expect(cell(regionRow(A.short), 'change')).toBe('+20.00%');
    expect(cell(regionRow(A.short), 'score')).toBe('8');
    expect(regionRow(A.short).getAttribute('aria-current')).toBe('true');
    expect(cell(regionRow(B.short), 'spot')).toBe('0.0500');
    expect(cell(regionRow(B.short), 'change')).toBe('+25.00%');
    expect(regionRow(B.short).hasAttribute('aria-current')).toBe(false);
    // the other regions do not offer it
    expect(regionRow(REGIONS[2]!.short).textContent).toContain('제공 안 함');
  });

  it('goes to a region from its name in that list, and keeps the type open', async () => {
    await mount();
    fireEvent.click(within(regionRow(B.short)).getByRole('link'));
    await flush();
    await flush();
    expect(new URLSearchParams(location.search).get('region')).toBe(B.short);
    expect(new URLSearchParams(location.search).get('open')).toBe('m7g.large');
    expect(regionRow(B.short).getAttribute('aria-current')).toBe('true');
  });

  it('says so when the region does not offer the type, lists the regions that do, and asks for no history', async () => {
    const { asked } = await mount({}, { type: 'g6e.xlarge', url: `/?open=g6e.xlarge&region=${B.short}` });
    expect(view().textContent).toContain('이 리전에서는 제공하지 않습니다');
    expect(screen.queryByRole('table', { name: 'AZ별 현황' })).toBeNull();
    expect(view().querySelector('[data-gauge]')).toBeNull();
    expect(cell(regionRow(A.short), 'spot')).toBe('0.9000');
    expect(regionRow(B.short).textContent).toContain('제공 안 함');
    expect(asked.some((path) => path.startsWith('/api/series'))).toBe(false);
    // the tabs stay, to go to a region that offers it
    expect(within(regionTabs()).getAllByRole('radio').length).toBe(REGIONS.length);
  });

  it('offers another try when the region does not load, and keeps the tabs', async () => {
    const { asked } = await mount({ [snapshotPath(A.code)]: error(500, 'internal') });
    const alert = within(view().querySelector<HTMLElement>('[data-quote]')!).getByRole('alert');
    expect(alert.textContent).toContain('데이터를 불러오지 못했습니다');
    expect(within(regionTabs()).getAllByRole('radio').length).toBe(REGIONS.length);
    const before = asked.filter((path) => path === snapshotPath(A.code)).length;
    fireEvent.click(within(alert).getByRole('button', { name: '다시 시도' }));
    await flush();
    expect(asked.filter((path) => path === snapshotPath(A.code)).length).toBe(before + 1);
  });

  it('says so for a type that the catalog does not know, with the way back and nothing else', async () => {
    const { asked } = await mount({}, { type: 'zz9.large' });
    expect(view().textContent).toContain('카탈로그에 없는 타입입니다');
    expect(view().querySelector('a[data-back]')).not.toBeNull();
    expect(view().querySelector('nav[data-rail]')).toBeNull();
    expect(view().querySelector('[data-panel]')).toBeNull();
    expect(asked.some((path) => path.startsWith('/api/series'))).toBe(false);
  });
});

describe('TypeView Spot against On-Demand by region', () => {
  const C = REGIONS[2]!;
  const gaps = () => view().querySelector<HTMLElement>('[data-panel="type-gaps"]');
  const gapChart = () => chartOf('On-Demand');

  it('draws the lowest Spot price beside the On-Demand price of every region that has both, under the list of regions', async () => {
    await mount();
    const box = gaps()!;
    expect(within(box).getByRole('heading', { name: '리전별 Spot과 On-Demand' })).toBeDefined();
    expect(box.textContent).toContain('시간당 USD');
    expect(box.querySelector('[data-chart="gap"]')).not.toBeNull();
    expect(view().querySelector('[data-panel="type-regions"]')!.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(gapChart()).toMatchObject({ label: 'region', start: 'spot', end: 'od', labels: ['Spot 최저가', 'On-Demand'], sort: false, zero: true, height: 160, animate: false });
    expect(String(gapChart()?.['ariaLabel'])).toBe('m7g.large의 리전별 Spot 최저가와 On-Demand 가격');
    // the regions in their order; the others do not offer the type
    expect(gapChart()?.['data']).toEqual([
      { region: A.short.toUpperCase(), spot: 0.03, od: 0.1 },
      { region: B.short.toUpperCase(), spot: 0.05, od: 0.1 },
    ]);
    expect(box.textContent).not.toContain('표시하지 않았습니다');
  });

  it('marks no region, and writes the zero of the axis as 0', async () => {
    await mount();
    // left alone, the chart colors the row with the widest gap, and the screen gives no reason for it
    expect(gapChart()?.['highlight']).toEqual([]);
    const format = gapChart()?.['format'] as (value: number) => string;
    expect(format(0)).toBe('0');
    expect(format(1.68)).toBe('1.680');
  });

  it('is not there when fewer than two regions have both prices', async () => {
    // one region offers this type
    await mount({}, { type: 'c6g.large', url: '/?open=c6g.large&region=all' });
    expect(gaps()).toBeNull();
    expect(gapChart()).toBeUndefined();
  });

  it('says how many regions it left out for lack of a price', async () => {
    const noOd = snapshotOf(C.code, [typeStatus('m7g.large', [{ az: `${C.code}a`, azId: 'cz-1', spot: 0.04, spotAt: AT - 60, score: null, scoreAt: null }], { od: null })], {}, AT);
    await mount({ [snapshotPath(C.code)]: noOd });
    expect((gapChart()?.['data'] as unknown[]).length).toBe(2);
    expect(gaps()?.textContent).toContain('가격이 없는 리전 1곳은 표시하지 않았습니다');
  });

  it('reads in English', async () => {
    await mount({}, { lang: 'en' });
    expect(gaps()?.textContent).toContain('Spot and On-Demand by region');
    expect(gaps()?.textContent).not.toMatch(/[\u3131-\uD79D]/);
    const chart = [...charts].reverse().find((props) => String(props['ariaLabel']).includes('On-Demand'));
    expect(chart?.['labels']).toEqual(['Lowest Spot price', 'On-Demand']);
    expect(String(chart?.['ariaLabel'])).not.toMatch(/[\u3131-\uD79D]/);
  });
});

describe('TypeView list of types', () => {
  it('lists the watched types, marks the one on screen and opens another from its name', async () => {
    await mount({}, { watched: ['m7g.xlarge', 'm7g.large', 'g6e.xlarge'] });
    expect((within(rail()).getByRole('radio', { name: '관심' }) as HTMLInputElement).checked).toBe(true);
    expect(railTypes()).toEqual(['g6e.xlarge', 'm7g.large', 'm7g.xlarge']);
    const current = rail().querySelector('li[data-type="m7g.large"] a')!;
    expect(current.getAttribute('aria-current')).toBe('true');
    expect(rail().querySelector('li[data-type="m7g.xlarge"] a')?.hasAttribute('aria-current')).toBe(false);
    // each line carries the lowest price of the region on screen
    expect(rail().querySelector('li[data-type="m7g.xlarge"]')?.textContent).toContain('0.0600');

    fireEvent.click(rail().querySelector('li[data-type="m7g.xlarge"] a')!);
    await flush();
    await flush();
    expect(new URLSearchParams(location.search).get('open')).toBe('m7g.xlarge');
    expect(within(view()).getByRole('heading', { level: 2, name: 'm7g.xlarge' })).toBe(document.activeElement);
  });

  it('lists the sizes of the same family in the order of their size', async () => {
    await mount({}, { watched: ['m7g.large'] });
    fireEvent.click(within(rail()).getByRole('radio', { name: '같은 계열' }));
    expect(railTypes()).toEqual(['m7g.medium', 'm7g.large', 'm7g.xlarge']);
    expect(rail().querySelector('li[data-type="m7g.large"] a')?.getAttribute('aria-current')).toBe('true');
  });

  it('starts on the family when nothing is watched, and says how to watch a type on the other tab', async () => {
    await mount();
    expect((within(rail()).getByRole('radio', { name: '같은 계열' }) as HTMLInputElement).checked).toBe(true);
    expect(railTypes()).toEqual(['m7g.medium', 'm7g.large', 'm7g.xlarge']);
    fireEvent.click(within(rail()).getByRole('radio', { name: '관심' }));
    expect(railTypes()).toEqual([]);
    expect(rail().textContent).toContain('관심 타입이 없습니다');
  });

  it("shows '-' for a type the region on screen does not offer", async () => {
    await mount({}, { watched: ['c6g.large', 'm7g.large'] });
    const line = rail().querySelector('li[data-type="c6g.large"]')!;
    expect(line.textContent).toContain('-');
    expect(line.textContent).not.toMatch(/NaN|undefined|null/);
  });
});

describe('TypeView closing', () => {
  it('goes back to the status screen with the link and with Escape, and keeps the rest of the address', async () => {
    await mount({}, { url: '/?mode=gpu&open=m7g.large&chg=7d' });
    const back = view().querySelector<HTMLAnchorElement>('a[data-back]')!;
    expect(back.textContent).toContain('현황으로');
    expect(back.getAttribute('href')).toBe('/?mode=gpu&chg=7d');
    fireEvent.click(back);
    expect(closed()).toBe(true);
    expect(location.search).toBe('?mode=gpu&chg=7d');
    cleanup();

    await mount();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(closed()).toBe(true);
    expect(location.search).toBe('');
  });

  it('leaves Escape to a control that used it', async () => {
    await mount();
    const used = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    used.preventDefault();
    document.body.dispatchEvent(used);
    expect(closed()).toBe(false);
  });

  it('leaves Escape to a field that has the focus, and closes from anything else', async () => {
    await mount();
    const field = document.createElement('input');
    const row = document.createElement('div');
    document.body.append(field, row);
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(closed()).toBe(false);
    // a choice of the screen is not a field to type in
    fireEvent.keyDown(within(regionTabs()).getAllByRole('radio')[0]!, { key: 'Escape' });
    expect(closed()).toBe(true);
    field.remove();
    row.remove();
  });

  it('lets Escape clear a range selected on the chart before it closes the screen', async () => {
    await mount();
    const onBrush = chartOf('가격 이력')?.['onBrush'] as (range: unknown) => void;
    act(() => onBrush({ from: 0, to: 5, fromKey: '', toKey: '', fromLabel: '', toLabel: '' }));
    const chart = section('가격 이력').querySelector('[data-chart-stub]')!;
    fireEvent.keyDown(chart, { key: 'Escape' });
    expect(closed()).toBe(false);
    act(() => onBrush(null));
    fireEvent.keyDown(chart, { key: 'Escape' });
    expect(closed()).toBe(true);
  });
});

describe('TypeView forecast link', () => {
  const link = () => view().querySelector('[data-forecast-link]');

  it('leads to the forecast of the type in the Region on screen', async () => {
    await mount({}, { type: 'g6e.xlarge', url: `/?open=g6e.xlarge&region=${B.short}` });
    expect(link()?.textContent).toBe('예측 보기');
    expect(link()?.getAttribute('href')).toBe(`/forecast?region=${B.code}&type=g6e.xlarge`);
  });

  it('leads to the home Region when every Region is on screen', async () => {
    await mount({}, { type: 'c6g.large', url: '/?open=c6g.large&region=all' });
    // the Region the app runs in
    expect(link()?.getAttribute('href')).toBe('/forecast?region=ap-northeast-2&type=c6g.large');
  });
});
