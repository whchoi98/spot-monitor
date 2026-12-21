import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { REGIONS, type RegionSnapshot } from '@spot-monitor/shared';
import type { Resource } from '../../app/useResource.js';
import { fakeLayout, resetBrowser } from '../../testing/dom.js';
import { L40S, snapshotOf, spec, summaryOf } from '../../testing/status.js';
import { parseFilters } from './filters.js';
import type { Row } from './rows.js';

const A = REGIONS[0]!;
const B = REGIONS[1]!;
/** when the snapshots of these tests were collected */
const AT = 1_797_675_600;

type Snapshots = Record<string, Resource<RegionSnapshot>>;
type Api = typeof import('../../app/api.js');

const loaded = (snapshot: RegionSnapshot): Resource<RegionSnapshot> => ({ data: snapshot, error: null, loadedAt: snapshot.builtAt, offline: false });
const row = (type: string, byRegion: Row['byRegion'], gpu = false): Row => ({ spec: spec(type, 2, 8, gpu ? L40S : null), byRegion });

interface Setup {
  rows: Row[];
  regions?: string[];
  snapshots?: Snapshots | ((api: Api) => Snapshots);
  compact?: boolean;
  url?: string;
  nowSec?: number;
  /** the types of the watchlist kept in this browser */
  watched?: string[];
}

async function mount({ rows, regions = [A.code], snapshots, compact = false, url = '/', nowSec = AT + 300, watched }: Setup) {
  vi.resetModules();
  resetBrowser(url);
  if (watched) localStorage.setItem('sm.watch', JSON.stringify(watched));
  vi.spyOn(Date, 'now').mockReturnValue(nowSec * 1000);
  const api = await import('../../app/api.js');
  const { useRoute } = await import('../../app/router.js');
  const { StatusTable } = await import('./StatusTable.js');
  const shown =
    typeof snapshots === 'function'
      ? snapshots(api)
      : (snapshots ?? Object.fromEntries(regions.map((code) => [code, loaded(snapshotOf(code, []))])));
  let current: { rows: Row[]; snapshots: Snapshots; returnTo?: string | null } = { rows, snapshots: shown };
  // the address is where the table reads its sort and its open row from, as on the real screen
  function Host() {
    const { query } = useRoute();
    return <StatusTable rows={current.rows} regions={regions} snapshots={current.snapshots} filters={parseFilters(query)} compact={compact} returnTo={current.returnTo} />;
  }
  const view = render(<Host />);
  return {
    ...view,
    /** new data arrives */
    update(next: { rows?: Row[]; snapshots?: Snapshots; returnTo?: string | null }) {
      current = { ...current, ...next };
      view.rerender(<Host />);
    },
  };
}

const dataRows = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>('tbody tr[data-type]')];
const cell = (root: HTMLElement, type: string, col: string) => {
  const found = root.querySelector<HTMLElement>(`tbody tr[data-type="${type}"] [data-col="${col}"]`);
  if (!found) throw new Error(`no cell ${col} in the row of ${type}`);
  return found;
};
const regionHead = (root: HTMLElement, short: string) => {
  const found = root.querySelector<HTMLElement>(`thead th[data-head="${short}"]`);
  if (!found) throw new Error(`no header for ${short}`);
  return found;
};
const sortButton = (root: HTMLElement, key: string) => {
  const found = root.querySelector<HTMLElement>(`thead button[data-sort="${key}"]`);
  if (!found) throw new Error(`no sort button for ${key}`);
  return found;
};
const filtersNow = () => parseFilters(new URLSearchParams(location.search));

let restoreLayout = () => {};
beforeAll(() => {
  restoreLayout = fakeLayout();
});
afterAll(() => restoreLayout());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('StatusTable rows', () => {
  it('renders only the rows in view of 1,400 and tells the full count', async () => {
    const rows = Array.from({ length: 1400 }, (_, i) => row(`m${i + 1}.large`, { [A.code]: summaryOf() }));
    const { container } = await mount({ rows });
    const rendered = dataRows(container);
    expect(rendered.length).toBeGreaterThan(10);
    expect(container.querySelectorAll('tr').length).toBeLessThan(80);
    // two header rows, then the 1,400 types
    expect(screen.getByRole('table').getAttribute('aria-rowcount')).toBe('1402');
    expect(rendered[0]?.getAttribute('aria-rowindex')).toBe('3');
    expect(rendered[0]?.dataset['type']).toBe('m1.large');
  });

  it('shows the cheapest AZ and its price, the savings, the score and the interruption range of a region', async () => {
    const rows = [row('m7g.large', { [A.code]: summaryOf({ minSpot: 0.0284, minAz: `${A.code}b`, savingsPct: 65, score: 9, interruption: 1 }) })];
    const { container } = await mount({ rows });
    const spot = cell(container, 'm7g.large', `${A.short}.spot`);
    expect(spot.textContent).toContain('0.0284');
    expect(spot.textContent).toContain(`${A.code}b`);
    expect(cell(container, 'm7g.large', `${A.short}.savings`).textContent).toBe('65%');
    expect(cell(container, 'm7g.large', `${A.short}.score`).textContent).toBe('9');
    expect(cell(container, 'm7g.large', `${A.short}.interruption`).textContent).toBe('5-10%');
    expect(cell(container, 'm7g.large', 'vcpu').textContent).toBe('2');
    expect(cell(container, 'm7g.large', 'mem').textContent).toBe('8');
  });

  it('shows the change of the price over the period of the address, with its direction', async () => {
    const rows = [
      row('m7g.large', { [A.code]: summaryOf({ change1dPct: 1.234, change7dPct: -12.5 }) }),
      row('m7g.xlarge', { [A.code]: summaryOf({ change1dPct: 0, change7dPct: 0.004 }) }),
    ];
    const day = await mount({ rows });
    const change = `${A.short}.change`;
    expect(cell(day.container, 'm7g.large', change).textContent).toBe('+1.23%');
    expect(cell(day.container, 'm7g.large', change).querySelector('[data-dir]')?.getAttribute('data-dir')).toBe('up');
    expect(cell(day.container, 'm7g.xlarge', change).textContent).toBe('0.00%');
    expect(cell(day.container, 'm7g.xlarge', change).querySelector('[data-dir]')?.getAttribute('data-dir')).toBe('flat');
    expect(day.container.querySelector(`thead [data-head="${change}"]`)?.textContent).toBe('24시간 변동');
    cleanup();
    const week = await mount({ rows, url: '/?chg=7d' });
    expect(cell(week.container, 'm7g.large', change).textContent).toBe('\u221212.50%');
    expect(cell(week.container, 'm7g.large', change).querySelector('[data-dir]')?.getAttribute('data-dir')).toBe('down');
    expect(cell(week.container, 'm7g.xlarge', change).textContent).toBe('0.00%');
    expect(week.container.querySelector(`thead [data-head="${change}"]`)?.textContent).toBe('7일 변동');
  });

  it("shows '-' with the reason, and not 0%, for a change from a snapshot without the earlier prices", async () => {
    // summaryOf has the shape of a snapshot built before the change fields: both changes are null
    const { container } = await mount({ rows: [row('m7g.large', { [A.code]: summaryOf() })] });
    const change = cell(container, 'm7g.large', `${A.short}.change`);
    expect(change.textContent).toBe('-');
    expect(change.querySelector('[data-dir]')?.getAttribute('data-dir')).toBe('none');
    expect(change.querySelector('[data-dir]')?.getAttribute('title')).toBe('비교할 이전 가격이 없습니다');
  });

  it("shows '-' with the reason for every missing value and never a raw empty value", async () => {
    const nothing = summaryOf({ minSpot: null, minAz: null, minAzId: null, minSpotAt: null, savingsPct: null, score: null, scoreAt: null, interruption: null });
    const { container } = await mount({ rows: [row('m7g.large', { [A.code]: nothing })] });
    for (const col of ['spot', 'savings', 'score', 'interruption']) {
      const empty = cell(container, 'm7g.large', `${A.short}.${col}`);
      expect(empty.textContent, col).toBe('-');
      expect(empty.title.length, col).toBeGreaterThan(0);
    }
    expect(cell(container, 'm7g.large', `${A.short}.change`).textContent).toBe('-');
    expect(cell(container, 'm7g.large', `${A.short}.spot`).title).toBe('수집한 Spot 가격이 없습니다');
    expect(screen.getByRole('table').textContent).not.toMatch(/NaN|undefined|null/);
  });

  it('never shows a number that is not finite', async () => {
    const broken = summaryOf({ minSpot: Number.NaN, savingsPct: Number.POSITIVE_INFINITY, score: Number.NaN });
    const { container } = await mount({ rows: [row('m7g.large', { [A.code]: broken })] });
    expect(cell(container, 'm7g.large', `${A.short}.savings`).textContent).toBe('-');
    expect(cell(container, 'm7g.large', `${A.short}.score`).textContent).toBe('-');
    expect(screen.getByRole('table').textContent).not.toMatch(/NaN|Infinity/);
  });

  it('labels a family score with the sizes it was asked for', async () => {
    const family = summaryOf({ score: 8, scoreKind: 'family', scoreBasis: ['m7g.medium', 'm7g.large', 'm7g.xlarge'] });
    const { container } = await mount({ rows: [row('m7g.4xlarge', { [A.code]: family })] });
    const score = cell(container, 'm7g.4xlarge', `${A.short}.score`);
    expect(score.textContent).toContain('8');
    expect(score.textContent).toContain('계열 점수(m7g medium~xlarge 기준)');
    expect(sortButton(container, `${A.short}.score`).textContent).toContain('계열 점수');
  });

  it('says that a score is not collected, with the reason', async () => {
    const skipped = (reason: 'limit' | 'fewer-than-3-sizes') =>
      summaryOf({ score: null, scoreAt: null, scoreKind: 'family', scoreState: 'skipped', scoreReason: reason });
    const rows = [row('c1.medium', { [A.code]: skipped('fewer-than-3-sizes') }), row('m7g.large', { [A.code]: skipped('limit') })];
    const { container } = await mount({ rows });
    const few = cell(container, 'c1.medium', `${A.short}.score`);
    expect(few.textContent).toContain('점수 수집 안 함');
    expect(few.textContent).toContain('Spot을 지원하는 크기가 3개 미만인 계열입니다');
    const limit = cell(container, 'm7g.large', `${A.short}.score`);
    expect(limit.textContent).toContain('점수 수집 안 함');
    expect(limit.textContent).toContain('요청 구성 한도 때문에 수집하지 않습니다');
  });

  it('says that an older generation is left out of score collection', async () => {
    const old = summaryOf({ score: null, scoreAt: null, scoreKind: 'type', scoreState: 'skipped', scoreReason: 'old-generation' });
    const { container } = await mount({ rows: [row('g4dn.xlarge', { [A.code]: old })] });
    const score = cell(container, 'g4dn.xlarge', `${A.short}.score`);
    expect(score.textContent).toContain('점수 수집 안 함');
    expect(score.textContent).toContain('점수 수집에서 제외한 이전 세대 계열입니다(GPU G4 이하, 일반 5세대 이하)');
  });

  it('says that a type is waiting for its first score', async () => {
    const pending = summaryOf({ score: null, scoreAt: null, scoreState: 'pending' });
    const { container } = await mount({ rows: [row('m7g.large', { [A.code]: pending })] });
    expect(cell(container, 'm7g.large', `${A.short}.score`).textContent).toContain('수집 대기');
  });

  it('spans the columns of a region that does not offer the type', async () => {
    const rows = [row('m7g.large', { [A.code]: summaryOf(), [B.code]: null })];
    const { container } = await mount({ rows, regions: [A.code, B.code] });
    const none = cell(container, 'm7g.large', B.short);
    expect(none.getAttribute('colspan')).toBe('3');
    expect(none.textContent).toBe('제공 안 함');
    expect(container.querySelector(`[data-col="${B.short}.spot"]`)).toBeNull();
  });

  it('shows the GPU of a type in GPU mode only, and a score that is the type own', async () => {
    const rows = [row('g6e.xlarge', { [A.code]: summaryOf({ score: 3 }) }, true)];
    const gpu = await mount({ rows, url: '/?mode=gpu' });
    expect(cell(gpu.container, 'g6e.xlarge', 'gpu').textContent).toBe('L40S x1, 45 GiB');
    expect(sortButton(gpu.container, `${A.short}.score`).textContent).toBe('점수');
    cleanup();
    const general = await mount({ rows: [row('m7g.large', { [A.code]: summaryOf() })] });
    expect(general.container.querySelector('[data-col="gpu"]')).toBeNull();
  });

  it('says so when no type passes the filters', async () => {
    await mount({ rows: [] });
    expect(screen.getByText('조건에 맞는 타입이 없습니다')).toBeTruthy();
    expect(screen.getByRole('table').getAttribute('aria-rowcount')).toBe('2');
  });

  it('says how to add a type when the watchlist switch is on and the watchlist is empty', async () => {
    await mount({ rows: [], url: '/?watch=1' });
    expect(screen.getByText('관심 타입이 없습니다. "관심만"을 끄고 표에서 타입 옆의 별을 누르면 추가됩니다')).toBeTruthy();
    expect(screen.queryByText('조건에 맞는 타입이 없습니다')).toBeNull();
    cleanup();
    // a watchlist whose types the filters leave out is the usual empty list
    await mount({ rows: [], url: '/?watch=1', watched: ['m7g.large'] });
    expect(screen.getByText('조건에 맞는 타입이 없습니다')).toBeTruthy();
  });
});

describe('StatusTable trend', () => {
  it('draws the lowest price of the last 7 days next to the change, colored by its direction', async () => {
    const rows = [
      row('m7g.large', { [A.code]: summaryOf({ trend: [null, null, 0.1, 0.12, 0.11, 0.13] }) }),
      row('m7g.xlarge', { [A.code]: summaryOf({ trend: [0.2, 0.2, 0.18] }) }),
    ];
    const { container } = await mount({ rows });
    const up = cell(container, 'm7g.large', `${A.short}.trend`);
    expect(up.querySelector('[data-spark]')?.getAttribute('data-spark')).toBe('up');
    expect(up.querySelector('svg')).not.toBeNull();
    expect(up.textContent).toContain('최근 7일 최저 0.1000, 최고 0.1300');
    expect(cell(container, 'm7g.xlarge', `${A.short}.trend`).querySelector('[data-spark]')?.getAttribute('data-spark')).toBe('down');
  });

  it("shows '-' with the reason where a snapshot has no trend", async () => {
    // summaryOf has the shape of a snapshot built before the trend was kept
    const { container } = await mount({ rows: [row('m7g.large', { [A.code]: summaryOf() }), row('m7g.xlarge', { [A.code]: { ...summaryOf(), trend: undefined as never } })] });
    for (const type of ['m7g.large', 'm7g.xlarge']) {
      const trend = cell(container, type, `${A.short}.trend`);
      expect(trend.textContent, type).toBe('-');
      expect(trend.querySelector('[data-spark]')?.getAttribute('title'), type).toBe('추이를 표현할 가격이 부족합니다');
    }
  });

  it('names the trend column and offers no sort by it', async () => {
    const { container } = await mount({ rows: [row('m7g.large', { [A.code]: summaryOf() })] });
    const head = container.querySelector(`thead th[data-head="${A.short}.trend"]`);
    expect(head?.textContent).toBe('7일 추이');
    expect(head?.querySelector('button')).toBeNull();
  });
});

describe('StatusTable watchlist', () => {
  const rows = ['m7g.large', 'm7g.xlarge', 'm7g.2xlarge'].map((type) => row(type, { [A.code]: summaryOf() }));
  const star = (root: HTMLElement, type: string) => cell(root, type, 'star').querySelector('button')!;

  it('has a star in every row that puts the type on the watchlist and takes it off, without opening the row', async () => {
    const { container } = await mount({ rows, watched: ['m7g.xlarge'] });
    expect(star(container, 'm7g.large').getAttribute('aria-pressed')).toBe('false');
    expect(star(container, 'm7g.xlarge').getAttribute('aria-pressed')).toBe('true');
    expect(star(container, 'm7g.large').getAttribute('aria-label')).toBe('m7g.large 관심 타입에 추가');

    fireEvent.click(star(container, 'm7g.large'));
    expect(star(container, 'm7g.large').getAttribute('aria-pressed')).toBe('true');
    expect(JSON.parse(localStorage.getItem('sm.watch') ?? '[]')).toEqual(['m7g.xlarge', 'm7g.large']);
    fireEvent.click(star(container, 'm7g.xlarge'));
    expect(JSON.parse(localStorage.getItem('sm.watch') ?? '[]')).toEqual(['m7g.large']);
    expect(location.search).toBe('');
  });

  it('leaves Enter and Space on a star to the star', async () => {
    const { container } = await mount({ rows });
    fireEvent.keyDown(star(container, 'm7g.large'), { key: 'Enter' });
    fireEvent.keyDown(star(container, 'm7g.large'), { key: ' ' });
    expect(location.search).toBe('');
  });

  it('keeps one star in the tab order, that of the row with the tab stop', async () => {
    const { container } = await mount({ rows });
    const stops = () => dataRows(container).map((r) => r.querySelector<HTMLElement>('[data-col="star"] button')!.tabIndex);
    expect(stops()).toEqual([0, -1, -1]);
    const first = dataRows(container)[0]!;
    first.focus();
    fireEvent.keyDown(first, { key: 'ArrowDown' });
    expect(stops()).toEqual([-1, 0, -1]);
  });

  it('names the star column for a screen reader', async () => {
    const { container } = await mount({ rows });
    expect(container.querySelector('thead th[data-head="star"]')?.textContent).toBe('관심');
  });
});

describe('StatusTable return from a type', () => {
  it('brings the row of the type into view and gives it the focus', async () => {
    const rows = Array.from({ length: 400 }, (_, i) => row(`m${i + 1}.large`, { [A.code]: summaryOf() }));
    const view = await mount({ rows });
    expect(view.container.querySelector('tr[data-type="m300.large"]')).toBeNull();
    // this DOM lays nothing out: give the list the height a browser measures, and tell of the scroll as a browser does
    const scroller = screen.getByRole('table').parentElement!;
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, get: () => 400 * 36 + 72 });
    view.update({ returnTo: 'm300.large' });
    expect(scroller.scrollTop).toBeGreaterThan(0);
    fireEvent.scroll(scroller);
    const back = view.container.querySelector<HTMLElement>('tr[data-type="m300.large"]');
    expect(back).not.toBeNull();
    expect(document.activeElement).toBe(back);
    expect(back?.tabIndex).toBe(0);
  });

  it('does it once: new data does not pull the focus back to that row', async () => {
    const rows = ['m7g.large', 'm7g.xlarge', 'm7g.2xlarge'].map((type) => row(type, { [A.code]: summaryOf() }));
    const view = await mount({ rows });
    view.update({ returnTo: 'm7g.xlarge' });
    expect(document.activeElement).toBe(dataRows(view.container)[1]);
    dataRows(view.container)[2]!.focus();
    view.update({ rows: [...rows] });
    expect(document.activeElement).toBe(dataRows(view.container)[2]);
  });

  it('leaves the focus alone when the filters no longer list that type', async () => {
    const rows = [row('m7g.large', { [A.code]: summaryOf() })];
    const view = await mount({ rows });
    view.update({ returnTo: 'c6g.large' });
    expect(document.activeElement).toBe(document.body);
  });
});

describe('StatusTable empty list', () => {
  const waiting: Resource<RegionSnapshot> = { data: null, error: null, loadedAt: null, offline: false };
  const said = (root: HTMLElement) => root.querySelector('[data-empty]')?.textContent;

  it('keeps the header when there is no row', async () => {
    const { container } = await mount({ rows: [] });
    expect(container.querySelector('thead')).not.toBeNull();
  });

  it('says what the region is waiting for, and not that no type matches, until its snapshot is there', async () => {
    const loading = await mount({ rows: [], snapshots: { [A.code]: waiting } });
    expect(said(loading.container)).toBe('불러오는 중');
    cleanup();
    const notReady = await mount({ rows: [], snapshots: (api) => ({ [A.code]: { ...waiting, error: new api.HttpError(503, 'snapshot-not-ready') } }) });
    expect(said(notReady.container)).toBe('아직 수집한 데이터가 없습니다');
    cleanup();
    const broken = await mount({ rows: [], snapshots: (api) => ({ [A.code]: { ...waiting, error: new api.HttpError(500, null) } }) });
    expect(said(broken.container)).toBe('데이터를 불러오지 못했습니다');
  });

  it('waits for a region that is still loading while another answered without a matching type', async () => {
    const regions = [A.code, B.code];
    const { container, update } = await mount({ rows: [], regions, snapshots: { [A.code]: loaded(snapshotOf(A.code, [])), [B.code]: waiting } });
    expect(said(container)).toBe('불러오는 중');
    update({ snapshots: { [A.code]: loaded(snapshotOf(A.code, [])), [B.code]: loaded(snapshotOf(B.code, [])) } });
    expect(said(container)).toBe('조건에 맞는 타입이 없습니다');
  });

  it('says that no type matches when a region answered and another failed: its header says which', async () => {
    const regions = [A.code, B.code];
    const { container } = await mount({
      rows: [],
      regions,
      snapshots: (api) => ({ [A.code]: loaded(snapshotOf(A.code, [])), [B.code]: { ...waiting, error: new api.HttpError(500, null) } }),
    });
    expect(said(container)).toBe('조건에 맞는 타입이 없습니다');
    expect(regionHead(container, B.short).textContent).toContain('데이터를 불러오지 못했습니다');
  });

  it('keeps to the last snapshot while a refresh fails', async () => {
    const stale: Resource<RegionSnapshot> = { ...loaded(snapshotOf(A.code, [], {}, AT)), error: new TypeError('Failed to fetch'), offline: true };
    const { container } = await mount({ rows: [], snapshots: { [A.code]: stale } });
    expect(said(container)).toBe('조건에 맞는 타입이 없습니다');
  });

  it('says how to fill an empty watchlist whatever the regions are waiting for', async () => {
    const { container } = await mount({ rows: [], url: '/?watch=1', snapshots: { [A.code]: waiting } });
    expect(said(container)).toContain('관심 타입이 없습니다');
  });
});

describe('StatusTable region headers', () => {
  it('shows when the prices of each region were collected', async () => {
    const snapshots = { [A.code]: loaded(snapshotOf(A.code, [], {}, AT)), [B.code]: loaded(snapshotOf(B.code, [], {}, AT - 600)) };
    const { container } = await mount({ rows: [], regions: [A.code, B.code], snapshots });
    const head = regionHead(container, A.short);
    expect(head.textContent).toContain(A.short.toUpperCase());
    expect(head.textContent).toContain(A.ko);
    expect(head.textContent).toContain('5분 전');
    expect(head.textContent).not.toContain('수집 지연');
    expect(head.getAttribute('colspan')).toBe('3');
    expect(regionHead(container, B.short).textContent).toContain('15분 전');
  });

  it('adds a delay notice when the prices are older than 30 minutes', async () => {
    const snapshots = { [A.code]: loaded(snapshotOf(A.code, [], {}, AT)) };
    const onTime = await mount({ rows: [], snapshots, nowSec: AT + 1800 });
    expect(regionHead(onTime.container, A.short).textContent).not.toContain('수집 지연');
    cleanup();
    const late = await mount({ rows: [], snapshots, nowSec: AT + 1801 });
    expect(regionHead(late.container, A.short).textContent).toContain('수집 지연');
    expect(regionHead(late.container, A.short).textContent).toContain('30분 전');
  });

  it('goes by the price collection, not by the time the snapshot was put together', async () => {
    const rebuilt = { ...snapshotOf(A.code, [], {}, AT), pricesAt: AT - 7200 };
    const { container } = await mount({ rows: [], snapshots: { [A.code]: loaded(rebuilt) } });
    expect(regionHead(container, A.short).textContent).toContain('2시간 전');
    expect(regionHead(container, A.short).textContent).toContain('수집 지연');
    cleanup();
    const noPrices = { ...snapshotOf(A.code, [], {}, AT), pricesAt: null };
    const second = await mount({ rows: [], snapshots: { [A.code]: loaded(noPrices) } });
    expect(regionHead(second.container, A.short).textContent).toContain('5분 전');
  });

  it('says that a region is loading, has no data yet, or failed', async () => {
    const waiting: Resource<RegionSnapshot> = { data: null, error: null, loadedAt: null, offline: false };
    const loading = await mount({ rows: [], snapshots: { [A.code]: waiting } });
    expect(regionHead(loading.container, A.short).textContent).toContain('불러오는 중');
    cleanup();
    const notReady = await mount({
      rows: [],
      snapshots: (api) => ({ [A.code]: { ...waiting, error: new api.HttpError(503, 'snapshot-not-ready') } }),
    });
    expect(regionHead(notReady.container, A.short).textContent).toContain('아직 수집한 데이터가 없습니다');
    cleanup();
    const broken = await mount({ rows: [], snapshots: (api) => ({ [A.code]: { ...waiting, error: new api.HttpError(500, null) } }) });
    expect(regionHead(broken.container, A.short).textContent).toContain('데이터를 불러오지 못했습니다');
  });

  it('keeps showing the last snapshot and its age while a refresh fails', async () => {
    const stale: Resource<RegionSnapshot> = { ...loaded(snapshotOf(A.code, [], {}, AT)), error: new TypeError('Failed to fetch'), offline: true };
    const { container } = await mount({ rows: [], snapshots: { [A.code]: stale }, nowSec: AT + 3 * 3600 });
    expect(regionHead(container, A.short).textContent).toContain('3시간 전');
    expect(regionHead(container, A.short).textContent).toContain('수집 지연');
  });
});

describe('StatusTable columns', () => {
  const rows = [row('m7g.large', { [A.code]: summaryOf() })];
  const cols = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>('tbody tr[data-type] [data-col]')].map((c) => c.dataset['col']);

  it('puts the specs before the regions on a wide screen', async () => {
    const { container } = await mount({ rows });
    expect(cols(container)).toEqual([
      'star',
      'type',
      'vcpu',
      'mem',
      `${A.short}.spot`,
      `${A.short}.change`,
      `${A.short}.trend`,
      `${A.short}.savings`,
      `${A.short}.score`,
      `${A.short}.interruption`,
    ]);
  });

  it('shows the price, the change and the score of each region where regions stand side by side', async () => {
    const both = [row('m7g.large', { [A.code]: summaryOf(), [B.code]: summaryOf() })];
    const { container } = await mount({ rows: both, regions: [A.code, B.code], url: '/?region=all' });
    expect(cols(container)).toEqual([
      'star',
      'type',
      'vcpu',
      'mem',
      ...[A, B].flatMap((r) => [`${r.short}.spot`, `${r.short}.change`, `${r.short}.score`]),
    ]);
    expect(container.querySelector(`thead [data-head="${A.short}.savings"]`)).toBeNull();
    expect(container.querySelector(`thead [data-head="${A.short}.trend"]`)).toBeNull();
    expect(regionHead(container, B.short).getAttribute('colspan')).toBe('3');
  });

  it('needs no more room for four regions than a 1,280px window gives, or a 1,440px window in GPU mode', async () => {
    const all = REGIONS.map((r) => r.code);
    const everywhere = Object.fromEntries(all.map((code) => [code, summaryOf()]));
    const minWidth = (root: HTMLElement) => Number.parseFloat(root.querySelector('table')!.style.minWidth);
    // the window less the page margins (48px), the border of the box (2px) and a scrollbar that takes room (15px)
    const general = await mount({ rows: [row('m7g.large', everywhere)], regions: all, url: '/?region=all' });
    expect(minWidth(general.container)).toBeLessThanOrEqual(1280 - 65);
    cleanup();
    const gpu = await mount({ rows: [row('g6e.xlarge', everywhere, true)], regions: all, url: '/?region=all&mode=gpu' });
    expect(minWidth(gpu.container)).toBeLessThanOrEqual(1440 - 65);
  });

  it('writes a score as the number alone where regions stand side by side, with what it stands for on hover', async () => {
    const family = summaryOf({ score: 8, scoreKind: 'family', scoreBasis: ['m7g.medium', 'm7g.large', 'm7g.xlarge'] });
    const rows = [row('m7g.4xlarge', { [A.code]: family, [B.code]: summaryOf({ score: 10 }) })];
    const { container } = await mount({ rows, regions: [A.code, B.code], url: '/?region=all' });
    const score = cell(container, 'm7g.4xlarge', `${A.short}.score`);
    // no meter: the number is all there is room for
    expect(score.querySelector('[aria-hidden="true"]')).toBeNull();
    // the number, then what a screen reader adds to it
    expect(score.textContent).toBe('8 계열 점수(m7g medium~xlarge 기준)');
    expect(score.title).toBe('계열 점수(m7g medium~xlarge 기준)');
    expect(cell(container, 'm7g.4xlarge', `${B.short}.score`).textContent?.trim()).toBe('10');
  });

  it("writes '-' with the reason for a score that is not collected or still queued where regions stand side by side", async () => {
    const skipped = summaryOf({ score: null, scoreAt: null, scoreKind: 'family', scoreState: 'skipped', scoreReason: 'fewer-than-3-sizes' });
    const pending = summaryOf({ score: null, scoreAt: null, scoreState: 'pending' });
    const { container } = await mount({ rows: [row('c1.medium', { [A.code]: skipped, [B.code]: pending })], regions: [A.code, B.code], url: '/?region=all' });
    const few = cell(container, 'c1.medium', `${A.short}.score`);
    expect(few.textContent).toBe('- 점수 수집 안 함: Spot을 지원하는 크기가 3개 미만인 계열입니다');
    expect(few.title).toBe('점수 수집 안 함: Spot을 지원하는 크기가 3개 미만인 계열입니다');
    const queued = cell(container, 'c1.medium', `${B.short}.score`);
    expect(queued.textContent).toBe('- 수집 대기: placement score 요청 구성에 아직 추가되지 않았습니다');
    expect(queued.title).toBe('수집 대기: placement score 요청 구성에 아직 추가되지 않았습니다');
  });

  it('names the change and the score shortly where regions stand side by side, with the full name on hover', async () => {
    const both = [row('m7g.large', { [A.code]: summaryOf(), [B.code]: summaryOf() })];
    const head = (root: HTMLElement, key: string) => root.querySelector<HTMLElement>(`thead th[data-head="${key}"]`)!;
    const day = await mount({ rows: both, regions: [A.code, B.code], url: '/?region=all' });
    expect(sortButton(day.container, `${A.short}.change`).textContent).toBe('24시간');
    expect(head(day.container, `${A.short}.change`).title).toBe('24시간 변동: 24시간 전 또는 7일 전 최저가와 비교한 변동률');
    expect(sortButton(day.container, `${B.short}.score`).textContent).toBe('점수');
    expect(head(day.container, `${B.short}.score`).title).toBe('계열 점수: placement score 1~10, 리전 전체에 1대를 요청한 점수');
    cleanup();
    const week = await mount({ rows: [row('g6e.xlarge', { [A.code]: summaryOf(), [B.code]: summaryOf() }, true)], regions: [A.code, B.code], url: '/?region=all&chg=7d&mode=gpu' });
    expect(sortButton(week.container, `${A.short}.change`).textContent).toBe('7일');
    expect(head(week.container, `${A.short}.change`).title).toBe('7일 변동: 24시간 전 또는 7일 전 최저가와 비교한 변동률');
    // in GPU mode the score is the type's own: the short name is the whole name
    expect(head(week.container, `${A.short}.score`).title).toBe('placement score 1~10, 리전 전체에 1대를 요청한 점수');
  });

  it('puts the one region right after the type on a narrow screen', async () => {
    const { container } = await mount({ rows, compact: true });
    expect(cols(container)).toEqual([
      'star',
      'type',
      `${A.short}.spot`,
      `${A.short}.change`,
      `${A.short}.trend`,
      `${A.short}.savings`,
      `${A.short}.score`,
      `${A.short}.interruption`,
      'vcpu',
      'mem',
    ]);
    expect(regionHead(container, A.short).textContent).toContain('5분 전');
  });

  it('sorts by a column from its header, best first, then the other way', async () => {
    const { container } = await mount({ rows });
    const savings = `${A.short}.savings`;
    expect(sortButton(container, 'type').closest('th')?.getAttribute('aria-sort')).toBe('ascending');
    expect(sortButton(container, savings).closest('th')?.hasAttribute('aria-sort')).toBe(false);

    fireEvent.click(sortButton(container, savings));
    expect(filtersNow()).toMatchObject({ sort: savings, dir: 'desc' });
    expect(sortButton(container, savings).closest('th')?.getAttribute('aria-sort')).toBe('descending');
    expect(sortButton(container, 'type').closest('th')?.hasAttribute('aria-sort')).toBe(false);

    fireEvent.click(sortButton(container, savings));
    expect(filtersNow()).toMatchObject({ sort: savings, dir: 'asc' });
    expect(sortButton(container, savings).closest('th')?.getAttribute('aria-sort')).toBe('ascending');

    fireEvent.click(sortButton(container, `${A.short}.spot`));
    expect(filtersNow()).toMatchObject({ sort: `${A.short}.spot`, dir: 'asc' });

    // the largest rise first
    fireEvent.click(sortButton(container, `${A.short}.change`));
    expect(filtersNow()).toMatchObject({ sort: `${A.short}.change`, dir: 'desc' });

    fireEvent.click(sortButton(container, 'type'));
    expect(location.search).toBe('');
    fireEvent.click(sortButton(container, 'type'));
    expect(filtersNow()).toMatchObject({ sort: 'type', dir: 'desc' });
  });

  it('keeps the other values of the address when it sorts', async () => {
    const { container } = await mount({ rows, url: '/?family=m7g&open=m7g.large' });
    fireEvent.click(sortButton(container, 'vcpu'));
    expect(filtersNow()).toMatchObject({ family: 'm7g', open: 'm7g.large', sort: 'vcpu', dir: 'asc' });
  });
});

describe('StatusTable keyboard', () => {
  const rows = ['m7g.large', 'm7g.xlarge', 'm7g.2xlarge'].map((type) => row(type, { [A.code]: summaryOf() }));

  it('opens the type of the focused row with Enter or Space, and of a clicked row', async () => {
    const { container } = await mount({ rows });
    const second = dataRows(container)[1]!;
    second.focus();
    fireEvent.keyDown(second, { key: 'Enter' });
    expect(filtersNow().open).toBe('m7g.xlarge');

    fireEvent.keyDown(dataRows(container)[2]!, { key: ' ' });
    expect(filtersNow().open).toBe('m7g.2xlarge');
    fireEvent.click(dataRows(container)[0]!);
    expect(filtersNow().open).toBe('m7g.large');
  });

  it('has one row in the tab order and moves it with the arrow keys', async () => {
    const { container } = await mount({ rows });
    expect(dataRows(container).map((r) => r.tabIndex)).toEqual([0, -1, -1]);
    const first = dataRows(container)[0]!;
    first.focus();
    fireEvent.keyDown(first, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(dataRows(container)[1]);
    expect(dataRows(container).map((r) => r.tabIndex)).toEqual([-1, 0, -1]);
    fireEvent.keyDown(dataRows(container)[1]!, { key: 'ArrowDown' });
    fireEvent.keyDown(dataRows(container)[2]!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(dataRows(container)[2]);
    fireEvent.keyDown(dataRows(container)[2]!, { key: 'Home' });
    expect(document.activeElement).toBe(dataRows(container)[0]);
    fireEvent.keyDown(dataRows(container)[0]!, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(dataRows(container)[0]);
    expect(location.search).toBe('');
  });

  it('waits for every region to answer before it goes back to the row of a type', async () => {
    const waiting: Resource<RegionSnapshot> = { data: null, error: null, loadedAt: null, offline: false };
    const view = await mount({ rows, snapshots: { [A.code]: waiting } });
    view.update({ returnTo: 'm7g.xlarge' });
    // the order of the rows is not final yet: a snapshot can still move the row
    expect(document.activeElement).toBe(document.body);
    view.update({ rows: [...rows].reverse(), snapshots: { [A.code]: loaded(snapshotOf(A.code, [])) } });
    expect(dataRows(view.container).map((r) => r.dataset['type'])).toEqual(['m7g.2xlarge', 'm7g.xlarge', 'm7g.large']);
    expect(document.activeElement).toBe(dataRows(view.container)[1]);
    expect(dataRows(view.container).map((r) => r.tabIndex)).toEqual([-1, 0, -1]);
  });

  it('leaves a key pressed with a modifier to the browser', async () => {
    const { container } = await mount({ rows });
    const first = dataRows(container)[0]!;
    first.focus();
    fireEvent.keyDown(first, { key: 'Enter', ctrlKey: true });
    fireEvent.keyDown(first, { key: 'ArrowDown', altKey: true });
    expect(location.search).toBe('');
    expect(document.activeElement).toBe(first);
  });
});
