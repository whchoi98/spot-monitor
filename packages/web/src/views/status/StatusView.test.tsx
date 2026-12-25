import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { act, type ReactNode } from 'react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { REGIONS } from '@spot-monitor/shared';
import { fakeLayout, resetBrowser, stubApi, stubMedia } from '../../testing/dom.js';
import { activeConfig, az, catalogOf, L40S, snapshotOf, spec, typeStatus } from '../../testing/status.js';

// The chart library draws nothing useful without a layout; what matters here is what the screen hands it.
const heatmaps = vi.hoisted(() => [] as Array<Record<string, unknown>>);
vi.mock('ztd-charts', async (original) => ({
  ...(await original<typeof import('ztd-charts')>()),
  Heatmap: (props: Record<string, unknown>) => {
    heatmaps.push(props);
    return <div data-chart-stub="" aria-label={String(props['ariaLabel'])} />;
  },
}));

const A = REGIONS[0]!;
const B = REGIONS[1]!;
/** when the snapshots of these tests were collected */
const AT = 1_797_675_600;
const CATALOG_PATH = '/api/catalog/instances';
const snapshotPath = (code: string) => `/api/snapshot/${code}`;

const catalog = catalogOf([spec('m7g.large', 2, 8), spec('m7g.xlarge', 4, 16), spec('c6g.large', 2, 4), spec('g6e.xlarge', 4, 32, L40S)]);
const configs = {
  'f:m7g': activeConfig('family', ['m7g.large', 'm7g.xlarge', 'm7g.2xlarge']),
  't:g6e.xlarge': activeConfig('type', ['g6e.xlarge']),
};
const snapshotA = snapshotOf(
  A.code,
  [
    typeStatus('m7g.large', [az(`${A.code}a`, 0.03, 8), az(`${A.code}b`, 0.04, 6)], { scoreConfigId: 'f:m7g' }),
    typeStatus('m7g.xlarge', [az(`${A.code}a`, 0.06, 8)], { scoreConfigId: 'f:m7g' }),
    typeStatus('c6g.large', [az(`${A.code}a`, 0.02)]),
    typeStatus('g6e.xlarge', [az(`${A.code}a`, 0.6, 3)], { scoreConfigId: 't:g6e.xlarge' }),
  ],
  configs,
  AT,
);
const snapshotB = snapshotOf(B.code, [typeStatus('m7g.large', [az(`${B.code}a`, 0.035)])], {}, AT);

const answers = (): Record<string, unknown> => ({
  [CATALOG_PATH]: catalog,
  ...Object.fromEntries(REGIONS.map((region) => [snapshotPath(region.code), snapshotOf(region.code, [], {}, AT)])),
  [snapshotPath(A.code)]: snapshotA,
  [snapshotPath(B.code)]: snapshotB,
});
const error = (status: number, code: string) => () => new Response(JSON.stringify({ error: code }), { status, headers: { 'content-type': 'application/json' } });

async function mount(url = '/', more: Record<string, unknown> = {}, watched: string[] = [], lang?: 'en') {
  vi.resetModules();
  resetBrowser(url);
  heatmaps.length = 0;
  if (watched.length > 0) localStorage.setItem('sm.watch', JSON.stringify(watched));
  if (lang) localStorage.setItem('sm.lang', lang);
  const asked = stubApi({ ...answers(), ...more });
  const { StatusView } = await import('./StatusView.js');
  const view = render(<StatusView />);
  // the requests of the first render answer
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  return { ...view, asked };
}

const rowTypes = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>('tbody tr[data-type]')].map((r) => r.dataset['type']);
const panel = (root: HTMLElement, name: string) => root.querySelector<HTMLElement>(`[data-panel="${name}"]`);
/** a type whose lowest price is `now`, was `day` 24 hours ago and `week` 7 days ago */
const moved = (code: string, type: string, now: number, day: number, week: number) => typeStatus(type, [{ ...az(`${code}a`, now), spot1d: day, spot7d: week }]);

let restoreLayout = () => {};
beforeAll(() => {
  restoreLayout = fakeLayout();
});
afterAll(() => restoreLayout());
// the clock stands five minutes after the collection, and time passes only when a test says so
beforeAll(() => void vi.useFakeTimers());
afterAll(() => void vi.useRealTimers());
afterEach(() => {
  cleanup();
  vi.setSystemTime((AT + 300) * 1000);
  vi.unstubAllGlobals();
});
beforeAll(() => void vi.setSystemTime((AT + 300) * 1000));

describe('StatusView', () => {
  it('turns the lowest score off with the reason when no type of the kind on screen has a score', async () => {
    const bare = snapshotOf(A.code, [typeStatus('m7g.large', [az(`${A.code}a`, 0.03)]), typeStatus('g6e.xlarge', [az(`${A.code}a`, 0.6, 3)], { scoreConfigId: 't:g6e.xlarge' })], configs, AT);
    const { container } = await mount('/', { [snapshotPath(A.code)]: bare });
    expect((screen.getByLabelText('최소 점수') as HTMLSelectElement).disabled).toBe(true);
    expect(container.querySelector('[data-no-scores]')?.textContent).toBe('이 화면의 타입에는 수집한 점수가 없습니다');
    cleanup();
    // the GPU types of the same region have one
    const gpu = await mount('/?mode=gpu', { [snapshotPath(A.code)]: bare });
    expect((screen.getByLabelText('최소 점수') as HTMLSelectElement).disabled).toBe(false);
    expect(gpu.container.querySelector('[data-no-scores]')).toBeNull();
  });

  it('leaves the lowest score on while the types have scores, and while the region has not answered', async () => {
    const { container } = await mount();
    expect((screen.getByLabelText('최소 점수') as HTMLSelectElement).disabled).toBe(false);
    expect(container.querySelector('[data-no-scores]')).toBeNull();
    cleanup();
    const waiting = await mount('/', { [snapshotPath(A.code)]: error(404, 'not-ready') });
    expect((screen.getByLabelText('최소 점수') as HTMLSelectElement).disabled).toBe(false);
    expect(waiting.container.querySelector('[data-no-scores]')).toBeNull();
  });

  it('asks for the catalog and the snapshot of the first region and shows its general types', async () => {
    const { container, asked } = await mount();
    expect([...asked].sort()).toEqual([CATALOG_PATH, snapshotPath(A.code)].sort());
    expect(rowTypes(container)).toEqual(['c6g.large', 'm7g.large', 'm7g.xlarge']);
    expect(screen.getByRole('status').textContent).toBe('타입 3개');
    expect(container.querySelector(`[data-col="${A.short}.spot"]`)?.textContent).toContain('0.0200');
    expect(container.querySelector(`thead [data-head="${B.short}"]`)).toBeNull();
  });

  it('asks only for the region of the address', async () => {
    const { container, asked } = await mount(`/?region=${B.short}`);
    expect([...asked].sort()).toEqual([CATALOG_PATH, snapshotPath(B.code)].sort());
    expect(rowTypes(container)).toEqual(['m7g.large']);
    expect(container.querySelector(`thead [data-head="${A.short}"]`)).toBeNull();
  });

  it('puts every region side by side for the comparison', async () => {
    const { container, asked } = await mount('/?region=all');
    expect([...asked].sort()).toEqual([CATALOG_PATH, ...REGIONS.map((r) => snapshotPath(r.code))].sort());
    expect(rowTypes(container)).toEqual(['c6g.large', 'm7g.large', 'm7g.xlarge']);
    expect(container.querySelector(`tr[data-type="m7g.xlarge"] [data-col="${B.short}"]`)?.textContent).toBe('제공 안 함');
  });

  it('follows the region chosen in the tools row', async () => {
    const { container } = await mount();
    fireEvent.click(container.querySelector(`input[name="region"][value="${B.short}"]`)!);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(rowTypes(container)).toEqual(['m7g.large']);
    expect(container.querySelector(`thead [data-head="${B.short}"]`)).not.toBeNull();
  });

  it('shows only the watched types while the switch of the tools row is on', async () => {
    const { container } = await mount('/?watch=1', {}, ['m7g.xlarge', 'g6e.xlarge']);
    expect(rowTypes(container)).toEqual(['m7g.xlarge']);
    expect(screen.getByRole('status').textContent).toBe('타입 1개');
    fireEvent.click(container.querySelector('button[data-watch]')!);
    expect(rowTypes(container)).toEqual(['c6g.large', 'm7g.large', 'm7g.xlarge']);
  });

  it('sorts by the change over the period the address names', async () => {
    const snapshot = snapshotOf(A.code, [moved(A.code, 'm7g.large', 0.11, 0.1, 0.2), moved(A.code, 'm7g.xlarge', 0.09, 0.1, 0.05), moved(A.code, 'c6g.large', 0.1, 0.1, 0.1)], {}, AT);
    const day = await mount(`/?sort=${A.short}.change&dir=desc`, { [snapshotPath(A.code)]: snapshot });
    expect(rowTypes(day.container)).toEqual(['m7g.large', 'c6g.large', 'm7g.xlarge']);
    cleanup();
    const week = await mount(`/?sort=${A.short}.change&dir=desc&chg=7d`, { [snapshotPath(A.code)]: snapshot });
    expect(rowTypes(week.container)).toEqual(['m7g.xlarge', 'c6g.large', 'm7g.large']);
  });

  it('filters, sorts and switches the mode by the address', async () => {
    const family = await mount('/?family=m7g');
    expect(rowTypes(family.container)).toEqual(['m7g.large', 'm7g.xlarge']);
    cleanup();
    const sorted = await mount(`/?sort=${A.short}.spot&dir=desc`);
    expect(rowTypes(sorted.container)).toEqual(['m7g.xlarge', 'm7g.large', 'c6g.large']);
    cleanup();
    const gpu = await mount('/?mode=gpu');
    expect(rowTypes(gpu.container)).toEqual(['g6e.xlarge']);
    expect(gpu.container.querySelector('[data-col="gpu"]')?.textContent).toBe('L40S x1, 45 GiB');
  });

  it('follows the kind of instance chosen in the tools row', async () => {
    const { container } = await mount();
    fireEvent.click(screen.getByRole('radio', { name: 'GPU' }));
    expect(rowTypes(container)).toEqual(['g6e.xlarge']);
    expect(screen.getByRole('status').textContent).toBe('타입 1개');
  });

  it('suggests the families of the mode on screen', async () => {
    const { container } = await mount();
    const options = () => [...container.querySelectorAll('datalist option')].map((o) => (o as HTMLOptionElement).value);
    expect(options()).toEqual(['c6g', 'm7g']);
    fireEvent.click(screen.getByRole('radio', { name: 'GPU' }));
    expect(options()).toEqual(['g6e']);
  });

  it('shows the three market panels of the one region on screen, between the tools row and the filters', async () => {
    const { container } = await mount();
    for (const name of ['pulse', 'groups', 'movers']) expect(panel(container, name), name).not.toBeNull();
    expect(panel(container, 'regions')).toBeNull();
    const order = [...container.querySelectorAll('[data-tools], [data-panel="pulse"], form, table, dl[data-notes]')].map((el) => el.tagName.toLowerCase());
    expect(order).toEqual(['div', 'section', 'form', 'table', 'dl']);
  });

  it('shows the comparison of the regions in place of the three panels', async () => {
    const { container } = await mount('/?region=all');
    expect(panel(container, 'regions')?.querySelectorAll('tr[data-region]').length).toBe(REGIONS.length);
    for (const name of ['pulse', 'groups', 'movers']) expect(panel(container, name), name).toBeNull();
  });

  it('works out the panels from every type of the kind on screen, whatever the detail filters say', async () => {
    const snapshot = snapshotOf(
      A.code,
      [moved(A.code, 'm7g.large', 0.11, 0.1, 0.2), moved(A.code, 'm7g.xlarge', 0.09, 0.1, 0.05), moved(A.code, 'c6g.large', 0.1, 0.1, 0.1), moved(A.code, 'g6e.xlarge', 0.7, 0.6, 0.6)],
      {},
      AT,
    );
    const figures = (root: HTMLElement) => [...panel(root, 'pulse')!.querySelectorAll('[data-share], [data-count]')].map((el) => el.textContent);
    const all = await mount('/', { [snapshotPath(A.code)]: snapshot });
    expect(rowTypes(all.container).length).toBe(3);
    const whole = figures(all.container);
    expect(whole[0]).toBe('33%');
    cleanup();
    const filtered = await mount('/?family=m7g&q=xl&score=1', { [snapshotPath(A.code)]: snapshot });
    expect(rowTypes(filtered.container).length).toBeLessThan(3);
    expect(figures(filtered.container)).toEqual(whole);
    cleanup();
    // the kind of instance and the period do change them
    const gpu = await mount('/?mode=gpu', { [snapshotPath(A.code)]: snapshot });
    expect(figures(gpu.container)[0]).toBe('100%');
    cleanup();
    const week = await mount('/?chg=7d', { [snapshotPath(A.code)]: snapshot });
    expect(panel(week.container, 'movers')?.querySelector('li[data-type]')?.getAttribute('data-type')).toBe('m7g.xlarge');
  });

  it('says in the panels what the region is waiting for', async () => {
    const { container } = await mount('/', { [snapshotPath(A.code)]: error(503, 'snapshot-not-ready') });
    for (const name of ['pulse', 'groups', 'movers']) expect(panel(container, name)?.textContent, name).toContain('아직 수집한 데이터가 없습니다');
  });

  it('says that the list is loading, and counts no types, until the snapshot of the region answers', async () => {
    const never = (() => new Promise<Response>(() => {})) as unknown as () => Response;
    const { container } = await mount('/', { [snapshotPath(A.code)]: never });
    expect(container.querySelector('[data-empty]')?.textContent).toBe('불러오는 중');
    expect(container.textContent).not.toContain('조건에 맞는 타입이 없습니다');
    expect(container.textContent).not.toContain('타입 0개');
  });

  it('says that the data could not be loaded, and counts no types, when the snapshot of the region failed', async () => {
    const { container } = await mount('/', { [snapshotPath(A.code)]: error(500, 'internal') });
    expect(container.querySelector('[data-empty]')?.textContent).toBe('데이터를 불러오지 못했습니다');
    expect(container.textContent).not.toContain('조건에 맞는 타입이 없습니다');
    expect(container.textContent).not.toContain('타입 0개');
  });

  it('counts the types once every region of the comparison answered', async () => {
    const never = (() => new Promise<Response>(() => {})) as unknown as () => Response;
    const waiting = await mount('/?region=all', { [snapshotPath(B.code)]: never });
    expect(rowTypes(waiting.container)).toEqual(['c6g.large', 'm7g.large', 'm7g.xlarge']);
    expect(waiting.container.textContent).not.toMatch(/타입 \d+개/);
    cleanup();
    const settled = await mount('/?region=all');
    expect(settled.container.textContent).toContain('타입 3개');
  });

  it('keeps the rows of the regions that answered while another has no data yet', async () => {
    const { container } = await mount('/?region=all', { [snapshotPath(B.code)]: error(503, 'snapshot-not-ready') });
    expect(rowTypes(container)).toEqual(['c6g.large', 'm7g.large', 'm7g.xlarge']);
    expect(container.querySelector(`thead [data-head="${B.short}"]`)?.textContent).toContain('아직 수집한 데이터가 없습니다');
    const compared = panel(container, 'regions')!.querySelector(`tr[data-region="${B.short}"]`)!;
    expect(compared.textContent).toContain('아직 수집한 데이터가 없습니다');
    expect(compared.querySelector('[data-col="index"]')?.textContent).toBe('-');
  });

  it('asks again for a region that failed, on request', async () => {
    const { container, asked } = await mount('/?region=all', { [snapshotPath(B.code)]: error(500, 'internal') });
    const head = container.querySelector(`thead [data-head="${B.short}"]`);
    expect(head?.textContent).toContain('데이터를 불러오지 못했습니다');
    const before = asked.filter((p) => p === snapshotPath(B.code)).length;
    fireEvent.click(head!.querySelector('button')!);
    expect(asked.filter((p) => p === snapshotPath(B.code)).length).toBe(before + 1);
  });

  it('says so when the catalog cannot be loaded and asks again on request', async () => {
    const { container, asked } = await mount('/', { [CATALOG_PATH]: error(500, 'internal') });
    expect(screen.getByRole('alert').textContent).toContain('데이터를 불러오지 못했습니다');
    expect(container.querySelector('table')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(asked.filter((p) => p === CATALOG_PATH).length).toBe(2);
  });

  it('says so while there is no catalog yet', async () => {
    const { container } = await mount('/', { [CATALOG_PATH]: error(503, 'catalog-not-ready') });
    expect(container.textContent).toContain('아직 수집한 데이터가 없습니다');
    expect(container.querySelector('table')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('asks for the snapshots again every minute, not for the catalog', async () => {
    const { asked } = await mount();
    expect(asked.filter((p) => p === snapshotPath(A.code)).length).toBe(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(asked.filter((p) => p === snapshotPath(A.code)).length).toBe(2);
    expect(asked.filter((p) => p === CATALOG_PATH).length).toBe(1);
  });

  it('shows one region on a narrow screen and asks only for it, whatever the address says about the comparison', async () => {
    stubMedia((query) => query === '(max-width: 899px)');
    const { container, asked } = await mount('/?region=all');
    expect(asked.filter((p) => p.startsWith('/api/snapshot/'))).toEqual([snapshotPath(A.code)]);
    expect([...container.querySelectorAll('thead [data-head]')].map((h) => h.getAttribute('data-head')).filter((h) => h === A.short || h === B.short)).toEqual([A.short]);
    expect((container.querySelector(`input[name="region"][value="${A.short}"]`) as HTMLInputElement).checked).toBe(true);
    expect(container.querySelector('input[name="region"][value="all"]')).toBeNull();
    expect(panel(container, 'regions')).toBeNull();
    expect(panel(container, 'pulse')).not.toBeNull();
  });

  it('shows no type screen until a type is open', async () => {
    const { container } = await mount();
    expect(container.querySelector('[data-view="type"]')).toBeNull();
    expect(container.querySelector('[data-tools]')).not.toBeNull();
  });

  it('shows the screen of the type the address names in place of the status, on the region of the address', async () => {
    const { container } = await mount(`/?region=${B.short}&open=m7g.large`);
    const view = container.querySelector<HTMLElement>('[data-view="type"]')!;
    expect(within(view).getByRole('heading', { level: 2, name: 'm7g.large' })).toBeTruthy();
    expect((within(view).getByRole('radio', { name: new RegExp(`^${B.short.toUpperCase()}\\b`) }) as HTMLInputElement).checked).toBe(true);
    expect(view.querySelector('[data-price]')?.textContent).toBe('0.0350');
    // the status is not on screen with it
    expect(container.querySelector('[data-tools]')).toBeNull();
    expect(container.querySelector('tr[data-type]')).toBeNull();
    expect(container.querySelector('dl[data-notes]')).toBeNull();
  });

  it('goes back to the status by taking the type out of the address, and keeps the filters', async () => {
    const { container } = await mount(`/?family=m7g&open=m7g.large`);
    fireEvent.click(container.querySelector('a[data-back]')!);
    expect(location.search).toBe('?family=m7g');
    expect(container.querySelector('[data-view="type"]')).toBeNull();
    expect(rowTypes(container)).toEqual(['m7g.large', 'm7g.xlarge']);
  });

  it('gives the focus to the row of a type when its screen closes', async () => {
    const { container } = await mount('/?open=m7g.xlarge');
    fireEvent.keyDown(document.body, { key: 'Escape' });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(container.querySelector('[data-view="type"]')).toBeNull();
    expect(document.activeElement).toBe(container.querySelector('tbody tr[data-type="m7g.xlarge"]'));
  });

  it('opens the screen of a type when its row is chosen', async () => {
    const { container } = await mount();
    fireEvent.click(container.querySelector('tbody tr[data-type="c6g.large"]')!);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(within(container.querySelector<HTMLElement>('[data-view="type"]')!).getByRole('heading', { level: 2, name: 'c6g.large' })).toBe(document.activeElement);
  });

  it('shows the type screen on a narrow screen as well, without a dialog', async () => {
    stubMedia((query) => query === '(max-width: 899px)');
    const { container } = await mount(`/?open=m7g.large`);
    expect(container.querySelector('[data-view="type"]')).not.toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('waits for the catalog before it shows the screen of a type', async () => {
    const { container } = await mount('/?open=m7g.large', { [CATALOG_PATH]: error(503, 'catalog-not-ready') });
    expect(container.querySelector('[data-view="type"]')).toBeNull();
    expect(screen.getByRole('status').textContent).toContain('수집');
  });

  it('explains the region columns under the table', async () => {
    const { container } = await mount();
    const notes = container.querySelector('dl[data-notes]');
    expect(notes?.textContent).toContain('최저가');
    expect(notes?.textContent).toContain('가장 저렴한 AZ와 그 AZ의 Spot 가격(시간당 USD)');
    expect(notes?.textContent).toContain('Spot Advisor의 중단 빈도 구간');
    // the index of the strip and of the comparison is explained here as well
    expect(notes?.textContent).toContain('Spot 지수');
    expect(notes?.textContent).toContain('중앙값');
  });

  it('explains the trend column of the one region on screen', async () => {
    const { container } = await mount();
    const terms = [...container.querySelectorAll('dl[data-notes] dt')].map((dt) => dt.textContent);
    expect(terms).toEqual(['최저가', '24시간 변동', '7일 추이', '할인', '점수', '중단', 'Spot 지수']);
  });

  it('explains only the columns the comparison of the regions shows', async () => {
    const { container } = await mount('/?region=all&chg=7d');
    const terms = [...container.querySelectorAll('dl[data-notes] dt')].map((dt) => dt.textContent);
    expect(terms).toEqual(['최저가', '7일 변동', '점수', 'Spot 지수']);
  });
});

describe('StatusView GPU score grid', () => {
  interface Cell {
    gpu: string;
    region: string;
    score: number;
    types: string[];
  }
  const scores = (root: HTMLElement) => panel(root, 'scores');
  const cells = () => heatmaps.at(-1)?.['data'] as Cell[];
  const codes = REGIONS.map((region) => region.short.toUpperCase());

  it('marks no cell: left alone, the chart outlines the first of the highest scores', async () => {
    await mount('/?region=all&mode=gpu');
    expect(heatmaps.at(-1)?.['highlight']).toEqual([]);
  });

  it('shows the best score of every GPU model in every region under the comparison, in the GPU view of all regions', async () => {
    const { container } = await mount('/?region=all&mode=gpu');
    const box = scores(container)!;
    expect(within(box).getByRole('heading', { name: 'GPU 모델별 placement score' })).toBeDefined();
    expect(box.querySelector('[data-chart="scores"]')).not.toBeNull();
    expect(panel(container, 'regions')!.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    const chart = heatmaps.at(-1)!;
    expect(chart).toMatchObject({ x: 'region', y: 'gpu', value: 'score', showValues: true, colorCenter: 5, legendLabels: ['낮음', '높음'], animate: false });
    expect(chart['ariaLabel']).toBe('GPU 모델과 리전별 최고 placement score');
    expect(Number(chart['height'])).toBeLessThanOrEqual(240);
    // a cell for every region in the order of the regions, so a region without a score keeps its column
    expect(cells().map((cell) => cell.region)).toEqual(codes);
    expect(cells().every((cell) => cell.gpu === 'L40S')).toBe(true);
    expect(cells()[0]).toMatchObject({ score: 3, types: ['g6e.xlarge'] });
    // no number stands in for a score that was not collected
    expect(cells().slice(1).every((cell) => Number.isNaN(cell.score) && cell.types.length === 0)).toBe(true);
    expect(box.textContent).toContain('가장 높은 값입니다');
    expect(box.textContent).toContain('빈 칸은');
  });

  it('names the GPU model, the region, the types and the score of a cell in its tooltip', async () => {
    await mount('/?region=all&mode=gpu');
    const tooltip = heatmaps.at(-1)?.['tooltip'] as (event: { datum: Cell | null }) => ReactNode;
    const tip = render(<>{tooltip({ datum: cells()[0]! })}</>).container;
    expect(tip.textContent).toContain('L40S');
    expect(tip.textContent).toContain(codes[0]);
    expect(tip.textContent).toContain('g6e.xlarge');
    expect(tip.querySelector('[data-score]')?.textContent).toBe('3');
    const blank = render(<>{tooltip({ datum: cells()[1]! })}</>).container;
    expect(blank.textContent).toContain('수집한 점수가 없습니다');
    expect(blank.textContent).not.toMatch(/NaN|undefined|null/);
  });

  it('is not there in the general view, nor when one region is on screen', async () => {
    const general = await mount('/?region=all');
    expect(scores(general.container)).toBeNull();
    cleanup();
    const one = await mount('/?mode=gpu');
    expect(scores(one.container)).toBeNull();
    expect(heatmaps.length).toBe(0);
  });

  it('says so in place of the chart when no GPU model has a collected score', async () => {
    const bare = snapshotOf(A.code, [typeStatus('g6e.xlarge', [az(`${A.code}a`, 0.6)])], {}, AT);
    const { container } = await mount('/?region=all&mode=gpu', { [snapshotPath(A.code)]: bare });
    expect(scores(container)?.textContent).toContain('표시할 점수가 없습니다');
    expect(scores(container)?.querySelector('[data-chart="scores"]')).toBeNull();
    expect(scores(container)?.textContent).not.toContain('가장 높은 값입니다');
    expect(heatmaps.length).toBe(0);
  });

  it('does not say that there are no scores while a region has not answered', async () => {
    const never = (() => new Promise<Response>(() => {})) as unknown as () => Response;
    const bare = snapshotOf(A.code, [typeStatus('g6e.xlarge', [az(`${A.code}a`, 0.6)])], {}, AT);
    const { container } = await mount('/?region=all&mode=gpu', { [snapshotPath(A.code)]: bare, [snapshotPath(B.code)]: never });
    expect(scores(container)?.textContent).not.toContain('표시할 점수가 없습니다');
    expect(scores(container)?.textContent).toContain('불러오는 중');
    expect(scores(container)?.querySelector('[data-chart="scores"]')).toBeNull();
  });

  it('shows the eight GPU models with the highest scores and says how many it left out', async () => {
    const names = Array.from({ length: 10 }, (_, i) => `g${i}x.xlarge`);
    const many = catalogOf(names.map((name, i) => spec(name, 4, 32, { ...L40S, name: `G${i}` })));
    const manyConfigs = Object.fromEntries(names.map((name) => [`t:${name}`, activeConfig('type', [name])]));
    const types = names.map((name, i) => typeStatus(name, [az(`${A.code}a`, 0.5, i + 1)], { scoreConfigId: `t:${name}` }));
    const { container } = await mount('/?region=all&mode=gpu', { [CATALOG_PATH]: many, [snapshotPath(A.code)]: snapshotOf(A.code, types, manyConfigs, AT) });
    expect([...new Set(cells().map((cell) => cell.gpu))]).toEqual(['G9', 'G8', 'G7', 'G6', 'G5', 'G4', 'G3', 'G2']);
    expect(cells().length).toBe(8 * REGIONS.length);
    expect(heatmaps.at(-1)?.['height']).toBe(240);
    expect(scores(container)?.textContent).toContain('최고 점수가 높은 GPU 모델 8개만 표시했습니다. 표시하지 않은 GPU 모델은 2개입니다');
  });

  it('counts the GPU models that have no score in any region in a sentence, by name', async () => {
    const some = catalogOf([spec('g6e.xlarge', 4, 32, L40S), spec('g4dn.xlarge', 4, 16, { ...L40S, name: 'T4' }), spec('g3.4xlarge', 16, 122, { ...L40S, name: 'M60' })]);
    const types = [
      typeStatus('g6e.xlarge', [az(`${A.code}a`, 0.6)], { scoreConfigId: 't:g6e.xlarge', score: 7, scoreAt: AT }),
      typeStatus('g4dn.xlarge', [az(`${A.code}a`, 0.2)]),
      typeStatus('g3.4xlarge', [az(`${A.code}a`, 0.4)]),
    ];
    const snapshot = snapshotOf(A.code, types, { 't:g6e.xlarge': activeConfig('type', ['g6e.xlarge']) }, AT);
    const { container } = await mount('/?region=all&mode=gpu', { [CATALOG_PATH]: some, [snapshotPath(A.code)]: snapshot });
    expect([...new Set(cells().map((cell) => cell.gpu))]).toEqual(['L40S']);
    expect(scores(container)?.textContent).toContain('점수가 없는 GPU 모델 2개는 표시하지 않았습니다(M60, T4)');
    cleanup();
    // every GPU model of the usual catalog has a score
    const usual = await mount('/?region=all&mode=gpu');
    expect(scores(usual.container)?.textContent).not.toContain('점수가 없는 GPU 모델');
  });

  it('reads in English', async () => {
    const { container } = await mount('/?region=all&mode=gpu', {}, [], 'en');
    expect(scores(container)?.textContent).toContain('Placement score by GPU model');
    expect(scores(container)?.textContent).not.toMatch(/[\u3131-\uD79D]/);
    expect(String(heatmaps.at(-1)?.['ariaLabel'])).not.toMatch(/[\u3131-\uD79D]/);
    expect(heatmaps.at(-1)?.['legendLabels']).toEqual(['Low', 'High']);
  });
});
