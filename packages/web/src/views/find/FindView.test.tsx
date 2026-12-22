import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { act } from 'react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { REGIONS, type InstanceSpec, type RegionSnapshot } from '@spot-monitor/shared';
import { fakeLayout, resetBrowser, stubApi, stubMedia } from '../../testing/dom.js';
import { activeConfig, az, catalogOf, L40S, snapshotOf, spec, typeStatus } from '../../testing/status.js';

// The chart library draws nothing useful without a layout; what matters here is what the screen hands it.
const charts = vi.hoisted(() => ({ scatter: [] as Array<Record<string, unknown>>, line: [] as Array<Record<string, unknown>> }));
vi.mock('ztd-charts', async (original) => ({
  ...(await original<typeof import('ztd-charts')>()),
  ScatterChart: (props: Record<string, unknown>) => {
    charts.scatter.push(props);
    return <div data-chart-stub="scatter" aria-label={String(props['ariaLabel'])} />;
  },
  LineChart: (props: Record<string, unknown>) => {
    charts.line.push(props);
    return <div data-chart-stub="line" aria-label={String(props['ariaLabel'])} />;
  },
}));

const IAD = REGIONS[0]!;
const ICN = REGIONS[3]!;
/** when the snapshots of these tests were collected */
const AT = 1_797_675_600;
const CATALOG_PATH = '/api/catalog/instances';
const snapshotPath = (code: string) => `/api/snapshot/${code}`;

const arm: InstanceSpec = { ...spec('m7g.2xlarge', 8, 32), arch: ['arm64'] };
const catalog = catalogOf([
  arm,
  spec('m6i.2xlarge', 8, 32),
  spec('t3.2xlarge', 8, 32),
  spec('c7i.4xlarge', 16, 32),
  spec('g6e.xlarge', 4, 32, L40S),
  spec('g5.xlarge', 4, 16, { name: 'A10G', maker: 'NVIDIA', count: 1, memMiBEach: 24 * 1024, memMiBTotal: 24 * 1024 }),
]);
const trend = (from: number, to: number) => Array.from({ length: 29 }, (_, i) => from + ((to - from) * i) / 28);
const east = snapshotOf(
  IAD.code,
  [
    typeStatus('m7g.2xlarge', [az(`${IAD.code}a`, 0.08), az(`${IAD.code}b`, 0.06)], { od: 0.3264, interruption: 2, trend: trend(0.05, 0.06) }),
    typeStatus('m6i.2xlarge', [az(`${IAD.code}a`, 0.12)], { od: 0.384, interruption: 0, trend: trend(0.13, 0.12) }),
    typeStatus('t3.2xlarge', [az(`${IAD.code}a`, 0.1)], { od: 0.3328, interruption: null }),
    typeStatus('c7i.4xlarge', [az(`${IAD.code}a`, 0.2)], { od: 0.714, interruption: 1 }),
    typeStatus('g6e.xlarge', [az(`${IAD.code}a`, 0.9, 7)], { od: 1.861, interruption: 3, scoreConfigId: 't:g6e.xlarge' }),
    typeStatus('g5.xlarge', [az(`${IAD.code}a`, 0.4)], { od: 1.006, interruption: 4 }),
    // a type the catalog does not have
    typeStatus('zz9.large', [az(`${IAD.code}a`, 0.01)]),
  ],
  { 't:g6e.xlarge': activeConfig('type', ['g6e.xlarge']) },
  AT,
);
const seoul = snapshotOf(ICN.code, [typeStatus('m7g.2xlarge', [az(`${ICN.code}a`, 0.07)], { od: 0.4, interruption: 0 })], {}, AT);

const answers = (more: Record<string, unknown> = {}): Record<string, unknown> => ({
  [CATALOG_PATH]: catalog,
  ...Object.fromEntries(REGIONS.map((region) => [snapshotPath(region.code), snapshotOf(region.code, [], {}, AT)])),
  [snapshotPath(IAD.code)]: east,
  [snapshotPath(ICN.code)]: seoul,
  ...more,
});
const error = (status: number, code: string) => () => new Response(JSON.stringify({ error: code }), { status, headers: { 'content-type': 'application/json' } });

const tick = (ms = 0) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

async function mount(url = '/find', more: Record<string, unknown> = {}) {
  vi.resetModules();
  resetBrowser(url);
  charts.scatter.length = 0;
  charts.line.length = 0;
  const asked = stubApi(answers(more));
  const { FindView } = await import('./FindView.js');
  const view = render(<FindView />);
  // the requests of the first render answer
  await tick();
  return { ...view, asked };
}

const rowKeys = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>('tbody tr[data-candidate]')].map((r) => r.dataset['candidate']);
const row = (root: HTMLElement, key: string) => root.querySelector<HTMLElement>(`tr[data-candidate="${key}"]`)!;
const cell = (root: HTMLElement, key: string, col: string) => row(root, key).querySelector<HTMLElement>(`[data-col="${col}"]`)!;
const control = <T extends HTMLElement>(root: HTMLElement, name: string) => root.querySelector<T>(`[name="${name}"]`)!;
const picked = (root: HTMLElement) => root.querySelector<HTMLElement>('[data-panel="picked"]')!;
const count = (root: HTMLElement) => root.querySelector<HTMLElement>('[data-count]')?.textContent;
const last = <T,>(list: T[]) => list[list.length - 1]!;
const ALL = ['m7g.2xlarge@iad', 'm7g.2xlarge@icn', 't3.2xlarge@iad', 'm6i.2xlarge@iad', 'c7i.4xlarge@iad'];

let restoreLayout = () => {};
beforeAll(() => {
  restoreLayout = fakeLayout();
});
afterAll(() => restoreLayout());
// the clock stands five minutes after the collection, and time passes only when a test says so
beforeAll(() => {
  vi.useFakeTimers();
  vi.setSystemTime((AT + 300) * 1000);
});
afterAll(() => void vi.useRealTimers());
afterEach(() => {
  cleanup();
  vi.setSystemTime((AT + 300) * 1000);
  vi.unstubAllGlobals();
});

describe('FindView', () => {
  it('asks for the catalog and the snapshot of every region, which the other parts of the page ask for as well', async () => {
    const { asked } = await mount();
    expect([...asked].sort()).toEqual([CATALOG_PATH, ...REGIONS.map((r) => snapshotPath(r.code))].sort());
  });

  it('lists every type and region that has a price, the cheapest first, and says how many there are', async () => {
    const { container } = await mount();
    expect(container.querySelector('[data-view="find"]')).not.toBeNull();
    expect(rowKeys(container)).toEqual(ALL);
    expect(count(container)).toBe('후보 5개');
    expect(cell(container, 'm7g.2xlarge@iad', 'price').textContent).toBe('0.0600');
    expect(cell(container, 'm7g.2xlarge@iad', 'perVcpu').textContent).toBe('0.0075');
    // the AZ by its ID, which names the same AZ in every account; the name of this site's account is the tooltip
    expect(cell(container, 'm7g.2xlarge@iad', 'az').textContent).toBe(`${IAD.code}b-id`);
    expect(cell(container, 'm7g.2xlarge@iad', 'az').getAttribute('title')).toBe(`${IAD.code}b`);
    expect(cell(container, 'm7g.2xlarge@iad', 'region').textContent).toContain('IAD');
    expect(cell(container, 'm7g.2xlarge@iad', 'savings').textContent).toBe('82%');
    expect(cell(container, 'm7g.2xlarge@iad', 'interruption').textContent).toBe('10-15%');
    expect(cell(container, 'm7g.2xlarge@iad', 'type').textContent).toContain('arm64');
    // the sparkline of a row carries a table of its own for a screen reader
    expect(container.querySelector('table[data-mode] > caption')?.textContent).toBe('조건에 맞는 타입과 리전의 조합');
  });

  it('links a type to its screen in the region of the row', async () => {
    const { container } = await mount();
    expect(cell(container, 'm7g.2xlarge@icn', 'type').querySelector('a')?.getAttribute('href')).toBe('/?open=m7g.2xlarge&region=icn');
    cleanup();
    const gpu = await mount('/find?mode=gpu');
    expect(cell(gpu.container, 'g6e.xlarge@iad', 'type').querySelector('a')?.getAttribute('href')).toBe('/?open=g6e.xlarge&region=iad&mode=gpu');
  });

  it('writes a changed condition to the address and narrows the list', async () => {
    const { container } = await mount();
    fireEvent.change(control<HTMLSelectElement>(container, 'arch'), { target: { value: 'arm64' } });
    expect(location.pathname + location.search).toBe('/find?arch=arm64');
    expect(rowKeys(container)).toEqual(['m7g.2xlarge@iad', 'm7g.2xlarge@icn']);
    expect(count(container)).toBe('후보 2개');

    fireEvent.click(container.querySelector('input[name="regions"][value="icn"]')!);
    expect(new URLSearchParams(location.search).get('regions')).toBe('icn');
    expect(rowKeys(container)).toEqual(['m7g.2xlarge@icn']);

    // every region again
    fireEvent.click(container.querySelector('input[name="regions"][value=""]')!);
    expect(new URLSearchParams(location.search).has('regions')).toBe(false);
    expect(rowKeys(container)).toEqual(['m7g.2xlarge@iad', 'm7g.2xlarge@icn']);
  });

  it('marks every region as on while none is chosen', async () => {
    const { container } = await mount();
    const any = container.querySelector<HTMLInputElement>('input[name="regions"][value=""]')!;
    expect(any.checked).toBe(true);
    expect(container.querySelector<HTMLInputElement>('input[name="regions"][value="icn"]')!.checked).toBe(false);
    fireEvent.click(container.querySelector('input[name="regions"][value="icn"]')!);
    expect(any.checked).toBe(false);
    expect(container.querySelector<HTMLInputElement>('input[name="regions"][value="icn"]')!.checked).toBe(true);
  });

  it('takes a typed size a moment after the typing stops', async () => {
    const { container } = await mount();
    const min = screen.getByRole('textbox', { name: 'vCPU 최소' });
    fireEvent.change(min, { target: { value: '16' } });
    expect(location.search).toBe('');
    await tick(250);
    expect(new URLSearchParams(location.search).get('vcpu')).toBe('16-');
    expect(rowKeys(container)).toEqual(['c7i.4xlarge@iad']);
  });

  it('narrows the list to an interruption band and leaves out a type without a value', async () => {
    const { container } = await mount();
    fireEvent.change(control<HTMLSelectElement>(container, 'int'), { target: { value: '10' } });
    expect(new URLSearchParams(location.search).get('int')).toBe('10');
    expect(rowKeys(container)).toEqual(['m7g.2xlarge@icn', 'm6i.2xlarge@iad', 'c7i.4xlarge@iad']);
  });

  it('sorts by the order chosen', async () => {
    const { container } = await mount();
    fireEvent.change(control<HTMLSelectElement>(container, 'sort'), { target: { value: 'stable' } });
    expect(new URLSearchParams(location.search).get('sort')).toBe('stable');
    expect(rowKeys(container)).toEqual(['m7g.2xlarge@icn', 'm6i.2xlarge@iad', 'c7i.4xlarge@iad', 'm7g.2xlarge@iad', 't3.2xlarge@iad']);
  });

  it('turns the score condition and the score order off, and says why, while no candidate has a score', async () => {
    const { container } = await mount();
    expect(control<HTMLSelectElement>(container, 'score').disabled).toBe(true);
    expect(control<HTMLSelectElement>(container, 'sort').querySelector<HTMLOptionElement>('option[value="score"]')!.disabled).toBe(true);
    const reason = container.querySelector<HTMLElement>('[data-no-scores]');
    expect(reason?.textContent).toBe('이 조건의 후보에는 수집한 점수가 없습니다');
    expect(control<HTMLSelectElement>(container, 'score').getAttribute('aria-describedby')).toBe(reason?.id);
    // a score that was not collected is a dash with the reason
    expect(cell(container, 'm7g.2xlarge@iad', 'score').textContent).toContain('-');
  });

  it('keeps a score condition that came with the address on, so that it can be taken away', async () => {
    const { container } = await mount('/find?score=5&sort=score');
    const select = control<HTMLSelectElement>(container, 'score');
    expect(select.disabled).toBe(false);
    expect(select.value).toBe('5');
    expect(control<HTMLSelectElement>(container, 'sort').querySelector<HTMLOptionElement>('option[value="score"]')!.disabled).toBe(false);
    expect(rowKeys(container)).toEqual([]);
    expect(container.querySelector('[data-empty]')?.textContent).toBe('조건에 맞는 후보가 없습니다');
    expect(container.querySelector('[data-no-scores]')).not.toBeNull();
    fireEvent.change(select, { target: { value: '' } });
    expect(new URLSearchParams(location.search).has('score')).toBe(false);
    expect(rowKeys(container)).toHaveLength(5);
  });

  it('has the score condition on where a candidate has a score', async () => {
    const { container } = await mount('/find?mode=gpu');
    expect(rowKeys(container)).toEqual(['g5.xlarge@iad', 'g6e.xlarge@iad']);
    expect(control<HTMLSelectElement>(container, 'score').disabled).toBe(false);
    expect(container.querySelector('[data-no-scores]')).toBeNull();
    expect(cell(container, 'g6e.xlarge@iad', 'score').textContent).toContain('7');
    fireEvent.change(control<HTMLSelectElement>(container, 'score'), { target: { value: '5' } });
    expect(rowKeys(container)).toEqual(['g6e.xlarge@iad']);
  });

  it('asks for the GPU memory in GPU mode only, and shows the GPU of each type there', async () => {
    const general = await mount();
    expect(screen.queryByRole('textbox', { name: 'GPU 메모리(GiB) 최소' })).toBeNull();
    expect(general.container.querySelector('th[data-col="gpu"]')).toBeNull();
    cleanup();
    const { container } = await mount('/find?mode=gpu');
    expect(cell(container, 'g6e.xlarge@iad', 'gpu').textContent).toContain('L40S');
    fireEvent.change(screen.getByRole('textbox', { name: 'GPU 메모리(GiB) 최소' }), { target: { value: '40' } });
    await tick(250);
    expect(new URLSearchParams(location.search).get('gmem')).toBe('40');
    expect(rowKeys(container)).toEqual(['g6e.xlarge@iad']);
  });

  it('changes the kind of instance from the form', async () => {
    const { container } = await mount('/find?gmem=40');
    fireEvent.click(container.querySelector('input[name="mode"][value="gpu"]')!);
    expect(new URLSearchParams(location.search).get('mode')).toBe('gpu');
    expect(rowKeys(container)).toEqual(['g6e.xlarge@iad']);
  });

  it('estimates how likely an instance is to stay for the hours asked for, and says it is an estimate', async () => {
    const { container } = await mount();
    // <5% a month, 24 hours
    expect(cell(container, 'm6i.2xlarge@iad', 'survival').textContent).toBe('99.8% 이상');
    expect(container.querySelector('th[data-col="survival"]')?.textContent).toBe('유지 추정 24시간');
    // without an interruption value there is nothing to estimate from
    const none = cell(container, 't3.2xlarge@iad', 'survival');
    expect(none.textContent).toContain('-');
    expect(none.getAttribute('title')).toBe('중단 빈도 값이 없어 추정하지 못했습니다');
    expect(within(none).getByText('중단 빈도 값이 없어 추정하지 못했습니다')).toBeTruthy();

    fireEvent.change(control<HTMLSelectElement>(container, 'hours'), { target: { value: '720' } });
    expect(new URLSearchParams(location.search).get('hours')).toBe('720');
    expect(cell(container, 'm6i.2xlarge@iad', 'survival').textContent).toBe('95.0% 이상');
    expect(container.querySelector('th[data-col="survival"]')?.textContent).toBe('유지 추정 30일');
    const notes = container.querySelector('[data-notes]')?.textContent ?? '';
    expect(notes).toContain('추정값입니다');
    expect(notes).toContain('720시간');
    // the estimate is for one instance: of several, one is interrupted sooner
    expect(notes).toContain('인스턴스 한 대');
    // and the AZ column is an ID, for the reason the note gives
    expect(notes).toContain('AZ ID');
  });

  it('selects a candidate into the address and offers four formats to copy', async () => {
    const { container } = await mount();
    expect(picked(container).textContent).toContain('표나 차트에서 후보를 선택하면');
    const box = container.querySelector<HTMLInputElement>('input[name="sel"][value="m7g.2xlarge@iad"]')!;
    expect(box.getAttribute('aria-label')).toBe('m7g.2xlarge IAD 선택');
    fireEvent.click(box);
    expect(new URLSearchParams(location.search).get('sel')).toBe('m7g.2xlarge@iad');
    expect(container.querySelector<HTMLInputElement>('input[name="sel"][value="m7g.2xlarge@iad"]')!.checked).toBe(true);
    expect(row(container, 'm7g.2xlarge@iad').hasAttribute('data-selected')).toBe(true);

    const panel = picked(container);
    expect(panel.textContent).toContain('후보 1개, 타입 1개');
    expect(within(panel).getAllByRole('radio').map((r) => (r as HTMLInputElement).value)).toEqual(['types', 'karpenter', 'asg', 'score']);
    expect(panel.querySelector('pre code')?.textContent).toBe('m7g.2xlarge');
    expect(panel.querySelector('button[data-copy="types"]')).not.toBeNull();
    // fewer than three types: the score would come back low
    expect(panel.querySelector('[data-few-types]')?.textContent).toContain('3개 이상 선택');
    expect(panel.querySelector('[data-mixed-arch]')).toBeNull();

    fireEvent.click(within(panel).getByRole('radio', { name: 'Karpenter' }));
    expect(panel.querySelector('pre code')?.textContent).toContain('values: ["m7g.2xlarge"]');
    fireEvent.click(within(panel).getByRole('radio', { name: 'Auto Scaling 그룹' }));
    expect(panel.querySelector('pre code')?.textContent).toContain('{ "InstanceType": "m7g.2xlarge" }');
    fireEvent.click(within(panel).getByRole('radio', { name: '점수 조회' }));
    const command = panel.querySelector('pre code')?.textContent ?? '';
    expect(command).toContain('aws ec2 get-spot-placement-scores');
    expect(command).toContain(`--region-names ${IAD.code}`);
    expect(command).toContain('--target-capacity 1 ');
    // one score per region, as the collected score: no AZ is asked for
    expect(command).not.toContain('single-availability-zone');
    expect(panel.querySelector('button[data-copy="score"]')).not.toBeNull();
  });

  it('puts the number of instances needed into the score command', async () => {
    const { container } = await mount('/find?sel=m7g.2xlarge@iad,m7g.2xlarge@icn&cap=20');
    expect((screen.getByRole('textbox', { name: '필요 대수' }) as HTMLInputElement).value).toBe('20');
    fireEvent.click(within(picked(container)).getByRole('radio', { name: '점수 조회' }));
    const command = picked(container).querySelector('pre code')?.textContent ?? '';
    expect(command).toContain('--target-capacity 20 ');
    expect(command).toContain(`--region-names ${IAD.code} ${ICN.code}`);

    fireEvent.change(screen.getByRole('textbox', { name: '필요 대수' }), { target: { value: '300' } });
    await tick(250);
    expect(new URLSearchParams(location.search).get('cap')).toBe('300');
    expect(picked(container).querySelector('pre code')?.textContent).toContain('--target-capacity 300 ');
  });

  it('lists what is selected, and takes one out or all of them', async () => {
    const { container } = await mount('/find?sel=m6i.2xlarge@iad,m7g.2xlarge@icn,c7i.4xlarge@iad&arch=arm64');
    const panel = picked(container);
    // a selection outlives the conditions: m6i and c7i are not in the list on screen
    expect(rowKeys(container)).toEqual(['m7g.2xlarge@iad', 'm7g.2xlarge@icn']);
    expect(panel.textContent).toContain('후보 3개, 타입 3개');
    expect(panel.querySelector('[data-few-types]')).toBeNull();
    // arm64 and x86_64 together: one launch template and one AMI do not start both
    expect(panel.querySelector('[data-mixed-arch]')?.textContent).toContain('x86_64, arm64');
    expect(panel.querySelector('pre code')?.textContent).toBe('c7i.4xlarge,m6i.2xlarge,m7g.2xlarge');

    fireEvent.click(within(panel).getByRole('button', { name: 'm6i.2xlarge IAD 선택 해제' }));
    expect(new URLSearchParams(location.search).get('sel')).toBe('m7g.2xlarge@icn,c7i.4xlarge@iad');
    fireEvent.click(within(picked(container)).getByRole('button', { name: '선택 해제' }));
    expect(new URLSearchParams(location.search).has('sel')).toBe(false);
    expect(new URLSearchParams(location.search).get('arch')).toBe('arm64');
  });

  it('clears the conditions and keeps the selection', async () => {
    const { container } = await mount('/find?arch=arm64&int=10&sel=m7g.2xlarge@icn&hours=72');
    fireEvent.click(screen.getByRole('button', { name: '조건 초기화' }));
    expect(location.pathname + location.search).toBe('/find?sel=m7g.2xlarge%40icn');
    expect(rowKeys(container)).toHaveLength(5);
    expect(screen.queryByRole('button', { name: '조건 초기화' })).toBeNull();
  });

  it('reads an address with values it cannot use as the defaults, and copies only types of the catalog', async () => {
    const { container } = await mount('/find?sel=zz9.large@iad,m7g.2xlarge@zz,m7g.2xlarge@iad&cap=0&hours=5&regions=zz&int=7&sort=nope&score=99&vcpu=9-1');
    expect(rowKeys(container)).toEqual(ALL);
    expect((screen.getByRole('textbox', { name: '필요 대수' }) as HTMLInputElement).value).toBe('1');
    expect(control<HTMLSelectElement>(container, 'hours').value).toBe('24');
    expect(control<HTMLSelectElement>(container, 'sort').value).toBe('price');
    expect(control<HTMLSelectElement>(container, 'int').value).toBe('');
    const panel = picked(container);
    expect(panel.textContent).toContain('후보 1개, 타입 1개');
    expect(panel.querySelector('pre code')?.textContent).toBe('m7g.2xlarge');
  });

  describe('with more candidates than the table shows', () => {
    const many = Array.from({ length: 250 }, (_, i) => `m${i + 1}.large`);
    const bigCatalog = catalogOf(many.map((type) => spec(type, 2, 8)));
    const big: RegionSnapshot = snapshotOf(
      IAD.code,
      many.map((type, i) => typeStatus(type, [az(`${IAD.code}a`, 0.01 + i / 1000)], { od: 1, interruption: 0 })),
      {},
      AT,
    );
    const more = { [CATALOG_PATH]: bigCatalog, [snapshotPath(IAD.code)]: big, [snapshotPath(ICN.code)]: snapshotOf(ICN.code, [], {}, AT) };

    it('shows 200 rows in the order chosen and says how many there are', async () => {
      const { container } = await mount('/find', more);
      expect(rowKeys(container)).toHaveLength(200);
      expect(rowKeys(container)[0]).toBe('m1.large@iad');
      expect(count(container)).toBe('후보 250개 중 200개 표시');
      expect((last(charts.scatter)['data'] as unknown[]).length).toBe(200);
    });

    it('takes no more than 20 selected candidates', async () => {
      const sel = many.slice(0, 20).map((type) => `${type}@iad`).join(',');
      const { container } = await mount(`/find?sel=${sel}`, more);
      expect(picked(container).textContent).toContain('후보 20개, 타입 20개');
      const next = container.querySelector<HTMLInputElement>('input[name="sel"][value="m21.large@iad"]')!;
      expect(next.disabled).toBe(true);
      expect(next.closest('td')?.getAttribute('title')).toBe('20개까지 선택할 수 있습니다');
      // one that is selected can still be taken out
      expect(container.querySelector<HTMLInputElement>('input[name="sel"][value="m20.large@iad"]')!.disabled).toBe(false);
    });
  });

  describe('charts', () => {
    it('hands the candidates on screen to the price chart, one row per interruption band', async () => {
      const { container } = await mount();
      expect(container.querySelector('[data-chart="bands"] [data-chart-stub="scatter"]')).not.toBeNull();
      const props = last(charts.scatter);
      const data = props['data'] as Array<{ key: string; price: number; band: number | null; row: number }>;
      expect(data.map((d) => d.key).sort()).toEqual([...ALL].sort());
      expect(props['x']).toBe('price');
      expect(props['y']).toBe('y');
      expect(props['ariaLabel']).toBe('중단 빈도 구간별 시간당 Spot 가격, 후보 5개');
      // the lowest band is the top row, and a type without a value has a row of its own under the others
      const rowOf = (key: string) => data.find((d) => d.key === key)!.row;
      expect(rowOf('m6i.2xlarge@iad')).toBeGreaterThan(rowOf('c7i.4xlarge@iad'));
      expect(rowOf('c7i.4xlarge@iad')).toBeGreaterThan(rowOf('m7g.2xlarge@iad'));
      expect(rowOf('t3.2xlarge@iad')).toBeLessThan(rowOf('m7g.2xlarge@iad'));
      const format = props['format'] as (value: number) => string;
      expect(format(rowOf('m6i.2xlarge@iad'))).toBe('<5%');
      expect(format(rowOf('t3.2xlarge@iad'))).toBe('값 없음');
      // a point stays near the line of its row
      for (const d of data) expect(Math.abs((d as unknown as { y: number }).y - d.row)).toBeLessThanOrEqual(0.3);
    });

    it('marks the selected candidates on the price chart, and a point pressed there changes the selection', async () => {
      const { container } = await mount('/find?sel=m6i.2xlarge@iad');
      const props = last(charts.scatter);
      const data = props['data'] as Array<{ key: string }>;
      const highlight = props['highlight'] as (d: { key: string }, i: number) => boolean;
      expect(data.filter((d, i) => highlight(d, i)).map((d) => d.key)).toEqual(['m6i.2xlarge@iad']);

      const press = (key: string) => act(() => (last(charts.scatter)['onClick'] as (e: unknown) => void)({ datum: data.find((d) => d.key === key), index: 0, key: '0', label: key, value: 0 }));
      press('c7i.4xlarge@iad');
      expect(new URLSearchParams(location.search).get('sel')).toBe('m6i.2xlarge@iad,c7i.4xlarge@iad');
      expect(container.querySelector<HTMLInputElement>('input[name="sel"][value="c7i.4xlarge@iad"]')!.checked).toBe(true);
      press('m6i.2xlarge@iad');
      expect(new URLSearchParams(location.search).get('sel')).toBe('c7i.4xlarge@iad');
    });

    it('marks nothing on the price chart while nothing is selected', async () => {
      await mount();
      expect(last(charts.scatter)['highlight']).toBe('none');
    });

    it('draws the 7-day prices of the first five candidates of the list while nothing is selected', async () => {
      const big = Array.from({ length: 7 }, (_, i) => `m${i + 1}.large`);
      const { container } = await mount('/find', {
        [CATALOG_PATH]: catalogOf(big.map((type) => spec(type, 2, 8))),
        [snapshotPath(IAD.code)]: snapshotOf(IAD.code, big.map((type, i) => typeStatus(type, [az(`${IAD.code}a`, 0.01 + i / 100)], { trend: trend(0.01, 0.01 + i / 100) })), {}, AT),
        [snapshotPath(ICN.code)]: snapshotOf(ICN.code, [], {}, AT),
      });
      expect(container.querySelector('[data-chart="trend"] [data-chart-stub="line"]')).not.toBeNull();
      const props = last(charts.line);
      const data = props['data'] as Array<{ name: string; t: number; v: number }>;
      expect([...new Set(data.map((d) => d.name))]).toEqual(['m1.large IAD', 'm2.large IAD', 'm3.large IAD', 'm4.large IAD', 'm5.large IAD']);
      expect(props['series']).toBe('name');
      expect(props['colorMode']).toBe('categorical');
      expect(props['ariaLabel']).toBe('후보 5개의 최근 7일 최저가');
      // one value every six hours, the last at the time the prices were collected
      const first = data.filter((d) => d.name === 'm1.large IAD');
      expect(first).toHaveLength(29);
      expect(first[28]!.t).toBe(AT * 1000);
      expect(first[0]!.t).toBe((AT - 7 * 86400) * 1000);
      expect(container.querySelector('[data-chart="trend"]')?.closest('section')?.textContent).toContain('목록의 위에서 5개');
    });

    it('draws the 7-day prices of the selected candidates', async () => {
      const { container } = await mount('/find?sel=m6i.2xlarge@iad,m7g.2xlarge@iad&arch=arm64');
      const data = last(charts.line)['data'] as Array<{ name: string }>;
      expect([...new Set(data.map((d) => d.name))]).toEqual(['m6i.2xlarge IAD', 'm7g.2xlarge IAD']);
      expect(container.querySelector('[data-chart="trend"]')?.closest('section')?.textContent).toContain('선택한 후보');
    });

    it('says so in place of the trend chart when no candidate on it has a trend', async () => {
      // c7i and t3 came without a trend
      const { container } = await mount('/find?sel=c7i.4xlarge@iad');
      expect(container.querySelector('[data-chart="trend"]')).toBeNull();
      expect(screen.getByText('추이를 표현할 가격이 부족합니다')).toBeTruthy();
    });
  });

  it('keeps to seven columns on a narrow screen', async () => {
    stubMedia(() => true);
    const { container } = await mount();
    expect([...container.querySelectorAll('thead th')].map((th) => th.getAttribute('data-col'))).toEqual(['select', 'type', 'region', 'price', 'score', 'interruption', 'survival']);
  });

  it('shows every column on a wide screen', async () => {
    const { container } = await mount();
    expect([...container.querySelectorAll('thead th')].map((th) => th.getAttribute('data-col'))).toEqual([
      'select', 'type', 'vcpu', 'mem', 'region', 'az', 'price', 'perVcpu', 'savings', 'score', 'interruption', 'survival', 'trend',
    ]);
  });

  it('says so when the catalog cannot be read and asks again on request', async () => {
    const { asked } = await mount('/find', { [CATALOG_PATH]: error(500, 'boom') });
    expect(screen.getByRole('alert').textContent).toContain('데이터를 불러오지 못했습니다');
    const before = asked.filter((path) => path === CATALOG_PATH).length;
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    await tick();
    expect(asked.filter((path) => path === CATALOG_PATH).length).toBe(before + 1);
  });

  it('lists what the regions that answered have, and says which region did not', async () => {
    const { container } = await mount('/find', { [snapshotPath(ICN.code)]: error(500, 'boom') });
    expect(rowKeys(container)).toEqual(['m7g.2xlarge@iad', 't3.2xlarge@iad', 'm6i.2xlarge@iad', 'c7i.4xlarge@iad']);
    expect(container.querySelector('[data-missing]')?.textContent).toContain('ICN');
    expect(container.querySelector('[data-missing]')?.textContent).toContain('데이터를 불러오지 못했습니다');
  });

  it('lists nothing while a region can still add candidates: the lines would move under the pointer when it answers', async () => {
    let answer: (response: Response) => void = () => {};
    const late = new Promise<Response>((done) => {
      answer = done;
    });
    const { container } = await mount('/find', { [snapshotPath(ICN.code)]: () => late });
    expect(rowKeys(container)).toEqual([]);
    expect(container.querySelector('[data-wait]')?.textContent).toBe('불러오는 중');
    // the charts read the same list: no history is asked for a list that is about to change
    expect(charts.scatter).toEqual([]);
    expect(charts.line).toEqual([]);

    answer(new Response(JSON.stringify(seoul), { headers: { 'content-type': 'application/json' } }));
    await tick();
    expect(rowKeys(container)).toEqual(ALL);
  });

  it('waits for the regions before it says that nothing fits', async () => {
    const { container } = await mount('/find', Object.fromEntries(REGIONS.map((region) => [snapshotPath(region.code), error(503, 'not-ready')])));
    expect(rowKeys(container)).toEqual([]);
    expect(container.querySelector('[data-empty]')).toBeNull();
    expect(count(container)).toBe('');
    expect(container.querySelector('[data-missing]')?.textContent).toContain('아직 수집한 데이터가 없습니다');
  });
});
