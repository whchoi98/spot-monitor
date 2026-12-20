import { cleanup, fireEvent, render } from '@testing-library/react';
import { act } from 'react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { REGIONS, type AzStatus, type InstanceCatalog, type RegionSnapshot } from '@spot-monitor/shared';
import type { Resource } from '../../../app/useResource.js';
import { CATALOG, resetBrowser, stubApi } from '../../../testing/dom.js';
import { az, snapshotOf, typeStatus } from '../../../testing/status.js';
import type { ChangePeriod } from '../market.js';

const A = REGIONS[0]!;
const B = REGIONS[1]!;
/** the time on the clock of these tests */
const NOW = 1_797_675_600;
type Snapshots = Record<string, Resource<RegionSnapshot>>;
type Api = typeof import('../../../app/api.js');

const loaded = (snapshot: RegionSnapshot): Resource<RegionSnapshot> => ({ data: snapshot, error: null, loadedAt: snapshot.builtAt, offline: false });
const failed = (error: Error): Resource<RegionSnapshot> => ({ data: null, error, loadedAt: null, offline: false });
const waiting: Resource<RegionSnapshot> = { data: null, error: null, loadedAt: null, offline: false };

const then = (name: string, spot: number, spot1d: number | null, spot7d: number | null = null): AzStatus => ({ ...az(name, spot), spot1d, spot7d });

/**
 * Lowest Spot as a percentage of On-Demand: now 30, 40, 50 and a day ago 25, 45, 50.
 * All types: 40.0 now, 45 then. GPU types (the two g6e): 45.0 now, 47.5 then.
 * Over 24 hours m7g.large rose, g6e.xlarge fell and g6e.4xlarge stayed; over 7 days m7g.large fell.
 */
function market(code: string, at = NOW - 600): RegionSnapshot {
  return snapshotOf(
    code,
    [
      typeStatus('g6e.4xlarge', [then(`${code}a`, 2, 2, 2)], { od: 4 }),
      typeStatus('g6e.xlarge', [then(`${code}a`, 0.8, 0.9, 0.8), then(`${code}b`, 1.5, 0.95, 1.5)], { od: 2 }),
      typeStatus('m7g.large', [then(`${code}a`, 0.3, 0.25, 0.4)], { od: 1 }),
    ],
    {},
    at,
  );
}

const everywhere = (): Snapshots => Object.fromEntries(REGIONS.map((region) => [region.code, loaded(market(region.code))]));

interface Setup {
  snapshots?: Snapshots | ((api: Api) => Snapshots);
  mode?: 'general' | 'gpu';
  period?: ChangePeriod;
  url?: string;
  lang?: 'en';
  /** a path the screen around the panel reads, as the status screen reads the snapshots it passes on */
  reads?: string;
}

async function mount({ snapshots = everywhere(), mode = 'general', period = '1d', url = '/?region=all', lang, reads }: Setup = {}) {
  vi.resetModules();
  resetBrowser(url);
  if (lang) localStorage.setItem('sm.lang', lang);
  const asked = stubApi({});
  const api = await import('../../../app/api.js');
  const { useResource } = await import('../../../app/useResource.js');
  const { RegionCompare } = await import('./RegionCompare.js');
  const shown = typeof snapshots === 'function' ? snapshots(api) : snapshots;
  function Host() {
    useResource(reads ?? null);
    return <RegionCompare snapshots={shown} catalog={CATALOG as InstanceCatalog} mode={mode} period={period} />;
  }
  const view = render(<Host />);
  const panel = view.container.querySelector<HTMLElement>('[data-panel="regions"]')!;
  const row = (short: string) => panel.querySelector<HTMLElement>(`tr[data-region="${short}"]`)!;
  const cell = (short: string, col: string) => row(short).querySelector(`[data-col="${col}"]`)?.textContent ?? null;
  return { ...view, asked, panel, row, cell };
}

beforeAll(() => void vi.useFakeTimers());
beforeAll(() => void vi.setSystemTime(NOW * 1000));
afterAll(() => void vi.useRealTimers());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('RegionCompare', () => {
  it('has a row for every region in the order of regions.json', async () => {
    const { panel, row } = await mount();
    expect(panel.querySelector('h2')?.textContent).toBe('리전 비교');
    expect([...panel.querySelectorAll<HTMLElement>('tr[data-region]')].map((tr) => tr.dataset['region'])).toEqual(REGIONS.map((r) => r.short));
    expect(row(A.short).querySelector('th')?.textContent).toContain(A.short.toUpperCase());
    expect(row(A.short).querySelector('th')?.textContent).toContain(A.ko);
  });

  it('shows the index, its change over 24 hours, the types that rose, stayed and fell, and when the prices were collected', async () => {
    const { panel, cell } = await mount();
    expect(panel.querySelector('th[data-head="index"]')?.textContent).toBe('Spot 지수');
    expect(cell(A.short, 'index')).toBe('40.0%');
    expect(cell(A.short, 'indexChange')).toBe('\u22125.0%p');
    expect(cell(A.short, 'up')).toBe('1');
    expect(cell(A.short, 'flat')).toBe('0');
    expect(cell(A.short, 'down')).toBe('0');
    expect(cell(A.short, 'collected')).toMatch(/^\d{2}:\d{2}$/);
  });

  it('counts the GPU types and shows their index in GPU mode', async () => {
    const { panel, cell } = await mount({ mode: 'gpu' });
    expect(panel.querySelector('th[data-head="index"]')?.textContent).toBe('GPU Spot 지수');
    expect(cell(A.short, 'index')).toBe('45.0%');
    expect(cell(A.short, 'indexChange')).toBe('\u22122.5%p');
    expect(cell(A.short, 'up')).toBe('0');
    expect(cell(A.short, 'flat')).toBe('1');
    expect(cell(A.short, 'down')).toBe('1');
  });

  it('counts by the period on screen and keeps the index change at 24 hours', async () => {
    const { panel, cell } = await mount({ period: '7d' });
    expect(cell(A.short, 'up')).toBe('0');
    expect(cell(A.short, 'down')).toBe('1');
    expect(cell(A.short, 'indexChange')).toBe('\u22125.0%p');
    expect(panel.querySelector('header')?.textContent).toContain('7일');
    expect(panel.querySelector('th[data-head="indexChange"]')?.textContent).toBe('지수 변동(24시간)');
  });

  it('says in words that the collection of a region is late, and keeps its figures', async () => {
    const { row, cell } = await mount({ snapshots: { ...everywhere(), [B.code]: loaded(market(B.code, NOW - 3600)) } });
    expect(row(B.short).textContent).toContain('수집 지연');
    expect(cell(B.short, 'index')).toBe('40.0%');
    expect(row(A.short).textContent).not.toContain('수집 지연');
  });

  it("shows '-' and the state in words, never 0, for a region without data", async () => {
    const { row, cell } = await mount({
      snapshots: (api) => ({ ...everywhere(), [A.code]: failed(new api.HttpError(503, 'snapshot-not-ready')), [B.code]: waiting }),
    });
    expect(row(A.short).textContent).toContain('아직 수집한 데이터가 없습니다');
    expect(row(B.short).textContent).toContain('불러오는 중');
    for (const col of ['index', 'indexChange', 'up', 'flat', 'down']) {
      expect(cell(A.short, col), col).toBe('-');
      expect(cell(B.short, col), col).toBe('-');
    }
  });

  it('asks again for a region that failed, on request', async () => {
    const path = `/api/snapshot/${B.code}`;
    const { asked, row } = await mount({ snapshots: (api) => ({ ...everywhere(), [B.code]: failed(new api.HttpError(500, 'internal')) }), reads: path });
    expect(row(B.short).textContent).toContain('데이터를 불러오지 못했습니다');
    // the first request has answered: a request still under way is not sent twice
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    const before = asked.filter((p) => p === path).length;
    fireEvent.click(row(B.short).querySelector('button')!);
    expect(asked.filter((p) => p === path).length).toBe(before + 1);
  });

  it("shows '-' for the counts, not 0, when a snapshot has no earlier prices", async () => {
    const old = snapshotOf(A.code, [typeStatus('m7g.large', [az(`${A.code}a`, 0.3)], { od: 1 })], {}, NOW - 600);
    const { row, cell } = await mount({ snapshots: { ...everywhere(), [A.code]: loaded(old) } });
    expect(cell(A.short, 'index')).toBe('30.0%');
    expect(cell(A.short, 'indexChange')).toBe('-');
    for (const col of ['up', 'flat', 'down']) expect(cell(A.short, col), col).toBe('-');
    expect(row(A.short).querySelector('[data-col="up"]')?.getAttribute('title')).toBe('비교할 이전 가격이 없습니다');
  });

  it('links each region to its own view, with the kind of instance and the period on screen', async () => {
    const plain = await mount();
    expect(plain.row(B.short).querySelector('a')?.getAttribute('href')).toBe(`/?region=${B.short}`);
    cleanup();
    const gpuWeek = await mount({ mode: 'gpu', period: '7d', url: '/?region=all&mode=gpu&chg=7d&family=g6e&sort=type' });
    expect(gpuWeek.row(B.short).querySelector('a')?.getAttribute('href')).toBe(`/?region=${B.short}&mode=gpu&chg=7d`);
    fireEvent.click(gpuWeek.row(B.short).querySelector('a')!);
    expect(location.search).toBe(`?region=${B.short}&mode=gpu&chg=7d`);
  });

  it('speaks English', async () => {
    const { panel, row } = await mount({ lang: 'en', snapshots: { ...everywhere(), [B.code]: loaded(market(B.code, NOW - 3600)) } });
    expect(panel.querySelector('h2')?.textContent).toBe('Regions compared');
    expect([...panel.querySelectorAll('thead th')].map((th) => th.textContent)).toEqual(['Region', 'Spot index', 'Index change (24h)', 'Up', 'Unchanged', 'Down', 'Prices collected']);
    expect(row(A.short).querySelector('th')?.textContent).toContain(A.en);
    expect(row(B.short).textContent).toContain('Collection delayed');
  });
});
