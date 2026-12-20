import { cleanup, render } from '@testing-library/react';
import { act } from 'react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { REGIONS, type AzStatus, type RegionSnapshot } from '@spot-monitor/shared';
import { CATALOG, resetBrowser, stubApi } from '../testing/dom.js';
import { az, snapshotOf, typeStatus } from '../testing/status.js';

const A = REGIONS[0]!;
const B = REGIONS[1]!;
/** the time on the clock of these tests */
const NOW = 1_797_675_600;
const snapshotPath = (code: string) => `/api/snapshot/${code}`;
const never = () => new Promise<Response>(() => {}) as unknown as Response;
const notReady = () => new Response('{}', { status: 503 });

const then = (name: string, spot: number, spot1d: number | null): AzStatus => ({ ...az(name, spot), spot1d });

/**
 * Lowest Spot as a percentage of On-Demand: now 30, 40, 50 and a day ago 25, 45, 50.
 * All types: 40.0 now, 45 then. GPU types (the two g6e): 45.0 now, 47.5 then.
 */
function market(code: string, at = NOW - 600): RegionSnapshot {
  return snapshotOf(
    code,
    [
      typeStatus('g6e.4xlarge', [then(`${code}a`, 2, 2)], { od: 4 }),
      typeStatus('g6e.xlarge', [then(`${code}a`, 0.8, 0.9), then(`${code}b`, 1.5, 0.95)], { od: 2 }),
      typeStatus('m7g.large', [then(`${code}a`, 0.3, 0.25)], { od: 1 }),
    ],
    {},
    at,
  );
}

async function mount(answers: Record<string, unknown>, url = '/', lang?: 'en') {
  vi.resetModules();
  resetBrowser(url);
  if (lang) localStorage.setItem('sm.lang', lang);
  const asked = stubApi({ '/api/catalog/instances': CATALOG, ...answers });
  const { RegionStrip } = await import('./RegionStrip.js');
  const view = render(<RegionStrip />);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  const cell = (short: string) => view.container.querySelector<HTMLAnchorElement>(`nav[data-strip] a[data-region="${short}"]`)!;
  const index = (short: string, scope: 'all' | 'gpu') => cell(short).querySelector<HTMLElement>(`[data-index="${scope}"]`);
  return { ...view, asked, cell, index };
}

beforeAll(() => void vi.useFakeTimers());
beforeAll(() => void vi.setSystemTime(NOW * 1000));
afterAll(() => void vi.useRealTimers());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('RegionStrip', () => {
  it('has a cell for every region in the order of regions.json, each a link to the status of that region', async () => {
    const { container } = await mount({});
    const cells = [...container.querySelectorAll<HTMLAnchorElement>('nav[data-strip] a[data-region]')];
    expect(cells.map((a) => a.getAttribute('data-region'))).toEqual(REGIONS.map((r) => r.short));
    expect(cells.map((a) => a.getAttribute('href'))).toEqual(REGIONS.map((r) => `/?region=${r.short}`));
    expect(container.querySelector('nav[data-strip]')?.getAttribute('aria-label')).toBe('리전별 Spot 지수');
    expect(cells[0]?.textContent).toContain(A.short.toUpperCase());
    expect(cells[0]?.textContent).toContain(A.ko);
  });

  it('keeps the kind of instance in the links and nothing else of the address', async () => {
    const { cell } = await mount({}, '/?mode=gpu&family=g6e&open=g6e.xlarge');
    expect(cell(B.short).getAttribute('href')).toBe(`/?region=${B.short}&mode=gpu`);
  });

  it('goes to the status of a region without loading the page, from any screen', async () => {
    const { cell } = await mount({}, '/collect');
    const notPrevented = cell(B.short).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
    expect(notPrevented).toBe(false);
    expect(location.pathname + location.search).toBe(`/?region=${B.short}`);
  });

  it('marks the region the status screen shows, and none on another screen or in the comparison', async () => {
    const marked = (cellOf: (short: string) => HTMLElement) => REGIONS.filter((r) => cellOf(r.short).getAttribute('aria-current') === 'true').map((r) => r.short);
    expect(marked((await mount({}, '/')).cell)).toEqual([A.short]);
    cleanup();
    expect(marked((await mount({}, `/?region=${B.short}&open=m7g.large`)).cell)).toEqual([B.short]);
    cleanup();
    expect(marked((await mount({}, '/?region=all')).cell)).toEqual([]);
    cleanup();
    expect(marked((await mount({}, `/collect?region=${B.short}`)).cell)).toEqual([]);
  });

  it('shows the index of all types and of the GPU types, each with its change over 24 hours in points', async () => {
    const { index } = await mount({ [snapshotPath(A.code)]: market(A.code) });
    expect(index(A.short, 'all')?.textContent).toBe('40.0%\u22125.0%p');
    expect(index(A.short, 'all')?.querySelector('[data-dir]')?.getAttribute('data-dir')).toBe('down');
    expect(index(A.short, 'gpu')?.textContent).toBe('GPU45.0%\u22122.5%p');
  });

  it('asks for each snapshot and for the catalog once, however many figures it shows', async () => {
    const { asked } = await mount({ [snapshotPath(A.code)]: market(A.code) });
    expect(asked.filter((path) => path === snapshotPath(A.code))).toHaveLength(1);
    expect(asked.filter((path) => path === '/api/catalog/instances')).toHaveLength(1);
  });

  it('shows - and says why for a region whose snapshot has not arrived', async () => {
    const { cell, index } = await mount({
      [snapshotPath(A.code)]: never,
      [snapshotPath(B.code)]: notReady,
    });
    expect(index(A.short, 'all')?.textContent).toBe('-');
    expect(cell(A.short).textContent).toContain('불러오는 중');
    expect(index(B.short, 'all')?.textContent).toBe('-');
    expect(cell(B.short).textContent).toContain('아직 수집한 데이터가 없습니다');
    // an answer that is an error
    expect(index(REGIONS[2]!.short, 'all')?.textContent).toBe('-');
    expect(cell(REGIONS[2]!.short).textContent).toContain('데이터를 불러오지 못했습니다');
    expect(index(A.short, 'gpu')).toBeNull();
  });

  it('says in words that the prices of a region are late and still shows its index', async () => {
    const { cell, index } = await mount({
      [snapshotPath(A.code)]: market(A.code, NOW - 1801),
      [snapshotPath(B.code)]: market(B.code, NOW - 1800),
    });
    expect(cell(A.short).textContent).toContain('수집 지연');
    expect(index(A.short, 'all')?.textContent).toBe('40.0%\u22125.0%p');
    expect(cell(B.short).textContent).not.toContain('수집 지연');
  });

  it('shows the index and - for its change when the snapshot has the shape from before the change fields', async () => {
    const old = snapshotOf(A.code, [typeStatus('m7g.large', [az(`${A.code}a`, 0.3)], { od: 1 }), typeStatus('g6e.xlarge', [az(`${A.code}a`, 0.8)], { od: 2 })]);
    const { index } = await mount({ [snapshotPath(A.code)]: { ...old, pricesAt: NOW - 600 } });
    const all = index(A.short, 'all')!;
    expect(all.textContent).toBe('35.0%-');
    expect(all.querySelector('[data-dir]')?.getAttribute('data-dir')).toBe('none');
    expect(all.querySelector('[data-dir]')?.getAttribute('title')).toBe('비교할 이전 가격이 없습니다');
  });

  it('shows - and never 0 for an index that no type has the prices for', async () => {
    const noOd = snapshotOf(A.code, [typeStatus('m7g.large', [then(`${A.code}a`, 0.3, 0.25)], { od: null })], {}, NOW - 600);
    const empty = snapshotOf(B.code, [], {}, NOW - 600);
    const { index } = await mount({ [snapshotPath(A.code)]: noOd, [snapshotPath(B.code)]: empty });
    for (const short of [A.short, B.short]) {
      expect(index(short, 'all')?.textContent).toBe('--');
      expect(index(short, 'all')?.querySelector('[data-value]')?.getAttribute('title')).toBe('지수를 계산할 가격이 없습니다');
      expect(index(short, 'gpu')?.textContent).toBe('GPU--');
    }
  });

  it('reads in English', async () => {
    const { container, cell } = await mount({ [snapshotPath(A.code)]: market(A.code, NOW - 3600) }, '/', 'en');
    expect(container.querySelector('nav[data-strip]')?.getAttribute('aria-label')).toBe('Spot index by region');
    expect(cell(A.short).textContent).toContain(A.en);
    expect(cell(A.short).textContent).toContain('Collection delayed');
  });
});
