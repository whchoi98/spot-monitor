import { cleanup, fireEvent, render } from '@testing-library/react';
import { act } from 'react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { REGIONS, customBytes, formulaLines, memoryNeed, type GpuSpec, type InstanceCatalog, type ModelCatalog, type ModelVariant } from '@spot-monitor/shared';
import { fakeLayout, resetBrowser, stubApi, stubMedia } from '../../testing/dom.js';
import { L40S, activeConfig, az, catalogOf, snapshotOf, spec, typeStatus } from '../../testing/status.js';

// The chart library draws nothing useful without a layout; what matters here is what the screen hands it.
const charts = vi.hoisted(() => ({ scatter: [] as Array<Record<string, unknown>>, bars: [] as Array<Record<string, unknown>> }));
vi.mock('ztd-charts', async (original) => ({
  ...(await original<typeof import('ztd-charts')>()),
  ScatterChart: (props: Record<string, unknown>) => {
    charts.scatter.push(props);
    return <div data-chart-stub="scatter" aria-label={String(props['ariaLabel'])} />;
  },
  BarChart: (props: Record<string, unknown>) => {
    charts.bars.push(props);
    return <div data-chart-stub="bar" aria-label={String(props['ariaLabel'])} />;
  },
}));

const IAD = REGIONS[0]!;
const ICN = REGIONS[3]!;
const GIB = 2 ** 30;
/** when the snapshots of these tests were collected */
const AT = 1_797_675_600;
const CATALOG_PATH = '/api/catalog/instances';
const MODELS_PATH = '/api/catalog/models';
const snapshotPath = (code: string) => `/api/snapshot/${code}`;

const gpu = (name: string, count: number, eachGiB: number): GpuSpec => ({ name, maker: 'NVIDIA', count, memMiBEach: eachGiB * 1024, memMiBTotal: count * eachGiB * 1024 });
const GPU_TYPES = ['g6e.xlarge', 'g6e.2xlarge', 'g5.xlarge', 'g6.12xlarge', 'g4dn.xlarge', 'p9.xlarge'];
const offered = (types: string[]): Record<string, string[]> => Object.fromEntries(types.map((type) => [type, ['az1']]));
const catalog: InstanceCatalog = {
  ...catalogOf([
    spec('g6e.xlarge', 4, 32, L40S),
    spec('g6e.2xlarge', 8, 64, L40S),
    spec('g5.xlarge', 4, 16, gpu('A10G', 1, 24)),
    spec('g6.12xlarge', 48, 192, gpu('L4', 4, 24)),
    spec('g4dn.xlarge', 4, 16, gpu('T4', 1, 16)),
    // a GPU family whose GPU values the catalog does not have
    spec('p9.xlarge', 4, 16),
    spec('m7i.4xlarge', 16, 64),
    spec('m7i.large', 2, 8),
  ]),
  regions: {
    [IAD.code]: { azs: {}, offerings: offered([...GPU_TYPES, 'm7i.4xlarge', 'm7i.large']), onDemand: {} },
    [ICN.code]: { azs: {}, offerings: offered(['g6e.xlarge', 'g5.xlarge']), onDemand: {} },
  },
};
const east = snapshotOf(
  IAD.code,
  [
    typeStatus('g6e.xlarge', [az(`${IAD.code}a`, 0.9)], { od: 1.861, interruption: 3, scoreConfigId: 't:g6e.xlarge', score: 7, scoreAt: AT - 600 }),
    typeStatus('g6e.2xlarge', [az(`${IAD.code}a`, null)], { od: 2.2 }),
    typeStatus('g5.xlarge', [az(`${IAD.code}a`, 0.5), az(`${IAD.code}b`, 0.4)], { od: 1.006, interruption: 4 }),
    typeStatus('g6.12xlarge', [az(`${IAD.code}a`, 2)], { od: 4.6 }),
    typeStatus('g4dn.xlarge', [az(`${IAD.code}a`, 0.2)], { od: 0.526 }),
    typeStatus('p9.xlarge', [az(`${IAD.code}a`, 5)]),
    typeStatus('m7i.4xlarge', [az(`${IAD.code}a`, 0.3)]),
    typeStatus('m7i.large', [az(`${IAD.code}a`, 0.03)]),
  ],
  { 't:g6e.xlarge': activeConfig('type', ['g6e.xlarge']) },
  AT,
);
const seoul = snapshotOf(ICN.code, [typeStatus('g6e.xlarge', [az(`${ICN.code}a`, 0.7)]), typeStatus('g5.xlarge', [az(`${ICN.code}a`, null)])], {}, AT);

const variant = (id: string, label: string, bytes: number, format: ModelVariant['format'] = 'safetensors'): ModelVariant => ({ id, label, format, repo: `r/${id}`, bytes, bitsPerParam: null });
const ARCH = { layers: 28, kvHeads: 4, headDim: 128, maxContext: 32768 };
const models = (over: Partial<ModelCatalog> = {}): ModelCatalog => ({
  builtAt: AT - 3600,
  skipped: [{ repo: 'x/gone', reason: 'not-found' }],
  models: [
    // listed after Alpha by name, first in the catalog: the catalog order decides what opens
    {
      id: 'z/alpha-7b', name: 'Alpha 7B', params: 7.6e9, arch: ARCH, gated: false, fetchedAt: AT - 3600,
      variants: [variant('orig', 'BF16', 20 * GIB), variant('awq', 'AWQ 4bit', 6 * GIB), variant('gguf-q4_k_m', 'Q4_K_M', 4 * GIB, 'gguf')],
    },
    { id: 'b/beta-9b', name: 'Beta 9B', params: 9.2e9, arch: null, gated: true, fetchedAt: AT - 7200, variants: [variant('orig', 'BF16', 18 * GIB)] },
  ],
  ...over,
});

const answers = (more: Record<string, unknown> = {}): Record<string, unknown> => ({
  [CATALOG_PATH]: catalog,
  [MODELS_PATH]: models(),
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

async function mount(url = '/gpu', more: Record<string, unknown> = {}, opts: { lang?: 'en' } = {}) {
  vi.resetModules();
  resetBrowser(url);
  if (opts.lang) localStorage.setItem('sm.lang', opts.lang);
  charts.scatter.length = 0;
  charts.bars.length = 0;
  const asked = stubApi(answers(more));
  const { GpuView } = await import('./GpuView.js');
  const view = render(<GpuView />);
  // the requests of the first render answer
  await tick();
  return { ...view, asked };
}

const control = <T extends HTMLElement>(root: HTMLElement, name: string) => root.querySelector<T>(`[name="${name}"]`)!;
const radio = (root: HTMLElement, name: string, value: string) => root.querySelector<HTMLInputElement>(`input[name="${name}"][value="${value}"]`)!;
const fits = (root: HTMLElement) => Object.fromEntries([...root.querySelectorAll<HTMLElement>('tbody tr[data-fit]')].map((tr) => [tr.dataset['type'], tr.dataset['fit']]));
const rowTypes = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>('tbody tr[data-type]')].map((tr) => tr.dataset['type']);
const cell = (root: HTMLElement, type: string, col: string) => root.querySelector<HTMLElement>(`tr[data-type="${type}"] [data-col="${col}"]`)!;
const need = (root: HTMLElement) => root.querySelector<HTMLElement>('[data-need]')?.textContent ?? '';
const query = () => Object.fromEntries(new URLSearchParams(location.search));
const last = <T,>(list: T[]) => list[list.length - 1]!;
const type = async (input: HTMLInputElement, text: string) => {
  fireEvent.change(input, { target: { value: text } });
  // the typing pause passes
  await tick(300);
};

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

describe('GpuView', () => {
  it('asks for both catalogs and the snapshot of every region', async () => {
    const { asked } = await mount();
    expect(asked).toContain(CATALOG_PATH);
    expect(asked).toContain(MODELS_PATH);
    for (const region of REGIONS) expect(asked).toContain(snapshotPath(region.code));
  });

  it('opens on the first model of the catalog and its first version, with a verdict per GPU type', async () => {
    const { container } = await mount();
    expect(container.querySelector('[data-view="gpu"]')).not.toBeNull();
    expect(control<HTMLSelectElement>(container, 'model').value).toBe('z/alpha-7b');
    expect(radio(container, 'q', 'orig').checked).toBe(true);
    // 20 GiB + 2 GiB + KV cache 0.4375 GiB
    expect(need(container)).toContain('22.44 GiB');
    expect(need(container)).toContain('추정');
    expect(fits(container)).toEqual({ 'g6e.xlarge': 'ok', 'g6e.2xlarge': 'ok', 'g6.12xlarge': 'ok', 'g5.xlarge': 'tight', 'g4dn.xlarge': 'no', 'p9.xlarge': 'unknown' });
    expect(query()).toEqual({});
  });

  it('lists the models by name, with a size to type last', async () => {
    const { container } = await mount();
    expect([...control<HTMLSelectElement>(container, 'model').options].map((o) => o.textContent)).toEqual(['Alpha 7B', 'Beta 9B', '직접 입력']);
    expect([...container.querySelectorAll<HTMLInputElement>('input[name="q"]')].map((i) => i.value)).toEqual(['orig', 'awq', 'gguf-q4_k_m']);
  });

  it('says the verdict in words, with the headroom and the number of GPUs', async () => {
    const { container } = await mount();
    expect(cell(container, 'g6e.xlarge', 'fit').textContent).toBe('가능');
    expect(cell(container, 'g5.xlarge', 'fit').textContent).toBe('여유 적음');
    expect(cell(container, 'g4dn.xlarge', 'fit').textContent).toBe('불가');
    expect(cell(container, 'p9.xlarge', 'fit').textContent).toContain('-');
    expect(cell(container, 'p9.xlarge', 'fit').getAttribute('title')).toBe('GPU 메모리 값이 없어 판정하지 못했습니다');
    expect(cell(container, 'g6e.xlarge', 'headroom').textContent).toBe('50%');
    expect(cell(container, 'g4dn.xlarge', 'headroom').textContent).toBe('-40%');
    expect(cell(container, 'p9.xlarge', 'headroom').textContent).toBe('-');
    expect(cell(container, 'g6e.xlarge', 'gpus').textContent).toBe('GPU 1개');
    expect(cell(container, 'g6.12xlarge', 'gpus').textContent).toBe('GPU 2개에 분산');
    expect(cell(container, 'g4dn.xlarge', 'gpus').textContent).toBe('-');
    expect(container.querySelector('thead [data-col="fit"]')?.textContent).toBe('판정(추정)');
    expect(container.querySelector('[data-count]')?.textContent).toBe('GPU 타입 6개 중 가능 3개(추정)');
  });

  it('shows the Spot status of the region beside the verdict', async () => {
    const { container } = await mount();
    expect(cell(container, 'g6e.xlarge', 'price-iad').textContent).toBe('0.9000');
    expect(cell(container, 'g6e.xlarge', 'score-iad').textContent).toContain('7');
    expect(cell(container, 'g6e.xlarge', 'savings').textContent).toBe('52%');
    expect(cell(container, 'g6e.xlarge', 'interruption').textContent).toBe('15-20%');
    expect(cell(container, 'g6e.2xlarge', 'price-iad').textContent).toBe('-');
    expect(cell(container, 'g6e.xlarge', 'type').querySelector('a')?.getAttribute('href')).toBe('/?open=g6e.xlarge&mode=gpu');
  });

  it('puts what fits first, the cheapest first, and sorts by what the form says', async () => {
    const { container } = await mount();
    expect(rowTypes(container)).toEqual(['g6e.xlarge', 'g6.12xlarge', 'g6e.2xlarge', 'g5.xlarge', 'g4dn.xlarge', 'p9.xlarge']);
    fireEvent.change(control(container, 'sort'), { target: { value: 'price' } });
    expect(query()).toEqual({ sort: 'price' });
    expect(rowTypes(container)).toEqual(['g4dn.xlarge', 'g5.xlarge', 'g6e.xlarge', 'g6.12xlarge', 'p9.xlarge', 'g6e.2xlarge']);
    fireEvent.change(control(container, 'sort'), { target: { value: 'fit' } });
    expect(query()).toEqual({});
  });

  it('changes the address, the need and the verdicts with the model', async () => {
    const { container } = await mount('/gpu?q=awq');
    fireEvent.change(control(container, 'model'), { target: { value: 'b/beta-9b' } });
    // the version of the other model does not carry over
    expect(query()).toEqual({ model: 'b/beta-9b' });
    // 18 GiB + 1.8 GiB + 3.6 GiB: the structure of the model was not read
    expect(need(container)).toContain('23.40 GiB');
    expect(fits(container)).toMatchObject({ 'g6e.xlarge': 'ok', 'g5.xlarge': 'tight', 'g4dn.xlarge': 'no' });
    expect([...container.querySelectorAll<HTMLInputElement>('input[name="q"]')].map((i) => i.value)).toEqual(['orig']);
  });

  it('changes them with the quantization', async () => {
    const { container } = await mount();
    fireEvent.click(radio(container, 'q', 'gguf-q4_k_m'));
    expect(query()).toEqual({ q: 'gguf-q4_k_m' });
    expect(need(container)).toContain('4.84 GiB');
    expect(fits(container)).toMatchObject({ 'g5.xlarge': 'ok', 'g4dn.xlarge': 'ok', 'p9.xlarge': 'unknown' });
    fireEvent.click(radio(container, 'q', 'orig'));
    expect(query()).toEqual({});
  });

  it('changes them with the context and the number of requests, a moment after the typing stops', async () => {
    const { container } = await mount();
    await type(control<HTMLInputElement>(container, 'ctx'), '32768');
    expect(query()).toEqual({ ctx: '32768' });
    // KV cache 1.75 GiB in place of 0.4375 GiB
    expect(need(container)).toContain('23.75 GiB');
    await type(control<HTMLInputElement>(container, 'conc'), '4');
    expect(query()).toEqual({ ctx: '32768', conc: '4' });
    // KV cache 7 GiB
    expect(need(container)).toContain('29.00 GiB');
    expect(fits(container)).toMatchObject({ 'g6e.xlarge': 'ok', 'g5.xlarge': 'tight' });
    expect(cell(container, 'g6e.xlarge', 'headroom').textContent).toBe('36%');
  });

  it('does not apply a number it cannot use, and says so', async () => {
    const { container } = await mount();
    const ctx = control<HTMLInputElement>(container, 'ctx');
    await type(ctx, '12');
    expect(query()).toEqual({});
    expect(ctx.getAttribute('aria-invalid')).toBe('true');
    expect(container.textContent).toContain('쓸 수 없는 값이어서 적용하지 않았습니다');
    expect(need(container)).toContain('22.44 GiB');
  });

  it('says what it could not read of a model', async () => {
    const { container } = await mount('/gpu?model=b/beta-9b');
    expect(container.querySelector('[data-model-note="noArch"]')?.textContent).toBe('모델 구조 값을 읽지 못해 KV 캐시를 파일 크기의 20%로 계산했습니다');
    expect(container.querySelector('[data-model-note="gated"]')?.textContent).toBe('접근 제한(gated) 저장소입니다');
    cleanup();
    const other = await mount();
    expect(other.container.querySelector('[data-model-note]')).toBeNull();
  });

  it('says when the context is above what the model takes', async () => {
    const { container } = await mount('/gpu?ctx=65536');
    expect(container.querySelector('[data-model-note="overContext"]')?.textContent).toBe('컨텍스트 65,536 토큰은 이 모델의 최대 컨텍스트 32,768 토큰보다 큽니다');
    cleanup();
    const within = await mount('/gpu?ctx=32768');
    expect(within.container.querySelector('[data-model-note="overContext"]')).toBeNull();
  });

  it('shows the formula as code that can be copied', async () => {
    const { container } = await mount();
    const input = { bytes: 20 * GIB, arch: ARCH, context: 8192, concurrency: 1 };
    expect(container.querySelector('[data-copy="formula"]')).not.toBeNull();
    expect(container.querySelector('[data-formula] pre code')?.textContent).toBe(formulaLines(memoryNeed(input), input).join('\n'));
    expect(container.querySelector('[data-formula] summary')?.textContent).toBe('계산식 보기');
  });

  it('says when the model was read', async () => {
    const { container } = await mount();
    expect(container.querySelector('[data-need] time')?.getAttribute('datetime')).toBe(new Date((AT - 3600) * 1000).toISOString());
  });

  it('estimates a model typed by hand', async () => {
    const { container } = await mount();
    expect(control(container, 'params')).toBeNull();
    fireEvent.change(control(container, 'model'), { target: { value: 'custom' } });
    expect(query()).toEqual({ model: 'custom' });
    expect(container.querySelector('[data-need]')).toBeNull();
    expect(container.querySelector('[data-need-hint]')?.textContent).toBe('파라미터 수와 파라미터당 비트를 입력하면 필요 메모리를 계산합니다');
    expect(container.querySelector('tbody tr[data-fit]')).toBeNull();
    expect(container.querySelector('input[name="q"]')).toBeNull();

    await type(control<HTMLInputElement>(container, 'params'), '7.6');
    await type(control<HTMLInputElement>(container, 'bits'), '4');
    expect(query()).toEqual({ model: 'custom', params: '7.6', bits: '4' });
    const typed = memoryNeed({ bytes: customBytes(7.6, 4), arch: null, context: 8192, concurrency: 1 });
    expect(need(container)).toContain(`${(typed.totalBytes / GIB).toFixed(2)} GiB`);
    expect(fits(container)).toMatchObject({ 'g4dn.xlarge': 'ok', 'p9.xlarge': 'unknown' });
    expect(container.querySelector('[data-model-note="custom"]')?.textContent).toBe('직접 입력한 모델은 KV 캐시를 파일 크기의 20%로 계산합니다');
    // a model that was not read has no time
    expect(container.querySelector('[data-need] time')).toBeNull();
  });

  it('works from a typed size while the model catalog has not been collected', async () => {
    const { container } = await mount('/gpu', { [MODELS_PATH]: error(503, 'models-not-ready') });
    expect(container.querySelector('[data-models-state="notReady"]')?.textContent).toBe('모델 카탈로그를 아직 수집하지 않았습니다. 모델 크기를 직접 입력하면 계산합니다');
    expect([...control<HTMLSelectElement>(container, 'model').options].map((o) => o.value)).toEqual(['custom']);
    await type(control<HTMLInputElement>(container, 'params'), '8');
    await type(control<HTMLInputElement>(container, 'bits'), '16');
    expect(query()).toEqual({ model: 'custom', params: '8', bits: '16' });
    // a file of 16e9 bytes, 20.8e9 bytes with the overhead and the KV cache
    expect(need(container)).toContain('19.37 GiB');
    expect(fits(container)).toMatchObject({ 'g6e.xlarge': 'ok', 'g5.xlarge': 'ok', 'g4dn.xlarge': 'tight' });
  });

  it('says so when the model catalog did not load, and asks again on request', async () => {
    const { container, asked } = await mount('/gpu', { [MODELS_PATH]: error(500, 'internal') });
    const note = container.querySelector<HTMLElement>('[data-models-state="failed"]')!;
    expect(note.textContent).toContain('모델 카탈로그를 불러오지 못했습니다. 모델 크기를 직접 입력하면 계산합니다');
    expect(control(container, 'params')).not.toBeNull();
    const before = asked.filter((path) => path === MODELS_PATH).length;
    fireEvent.click(note.querySelector('button')!);
    await tick();
    expect(asked.filter((path) => path === MODELS_PATH).length).toBe(before + 1);
  });

  it('treats an answer that is not a model catalog as one that did not load', async () => {
    for (const answer of [{ builtAt: AT, models: [{ id: 'z/alpha-7b', name: 'Alpha 7B' }] }, { builtAt: AT, models: models().models }, { models: 3 }, []]) {
      const { container } = await mount('/gpu', { [MODELS_PATH]: answer });
      expect(container.querySelector('[data-models-state="failed"]')?.textContent).toContain('모델 카탈로그를 불러오지 못했습니다');
      expect([...control<HTMLSelectElement>(container, 'model').options].map((o) => o.value)).toEqual(['custom']);
      await type(control<HTMLInputElement>(container, 'params'), '8');
      await type(control<HTMLInputElement>(container, 'bits'), '16');
      expect(need(container)).toContain('19.37 GiB');
      cleanup();
    }
  });

  it('says "추정" where verdicts are counted, compared and drawn', async () => {
    const { container } = await mount('/gpu?view=matrix');
    expect(container.querySelector('table[data-matrix] caption')?.textContent).toBe('GPU 타입과 양자화별 판정(추정)');
    expect(container.querySelector('[data-count]')?.textContent).toBe('GPU 타입 6개 중 가능 3개(추정)');
    // a type above the line is not always one that fits: the hint says what the table says
    expect(container.querySelector('[data-panel="fit"]')?.textContent).toContain('가로선이 필요 메모리(추정)입니다. GPU 메모리 합계가 선보다 위에 있어도 여유가 10% 미만이면 판정은 여유 적음입니다');
  });

  it('says when the model catalog is older than three days', async () => {
    const { container } = await mount('/gpu', { [MODELS_PATH]: models({ builtAt: AT - 3 * 86400 - 600 }) });
    expect(container.querySelector('[data-models-state="stale"]')?.textContent).toContain('모델 카탈로그 수집이 지연되고 있습니다');
    expect(need(container)).toContain('22.44 GiB');
    cleanup();
    const fresh = await mount('/gpu', { [MODELS_PATH]: models({ builtAt: AT - 2 * 86400 }) });
    expect(fresh.container.querySelector('[data-models-state]')).toBeNull();
  });

  it('compares the versions of the model in the other view, one column each', async () => {
    const { container } = await mount();
    expect(container.querySelector('table[data-matrix]')).toBeNull();
    fireEvent.click(radio(container, 'view', 'matrix'));
    expect(query()).toEqual({ view: 'matrix' });
    const matrix = container.querySelector<HTMLElement>('table[data-matrix]')!;
    expect([...matrix.querySelectorAll('thead th[data-variant]')].map((th) => th.textContent)).toEqual(['BF16', 'AWQ 4bit', 'Q4_K_M']);
    // the smallest GPU memory first
    expect(rowTypes(matrix)).toEqual(['g4dn.xlarge', 'g5.xlarge', 'g6e.xlarge', 'g6e.2xlarge', 'g6.12xlarge', 'p9.xlarge']);
    const cells = (name: string) => [...matrix.querySelectorAll<HTMLElement>(`tr[data-type="${name}"] td[data-fit]`)].map((td) => td.dataset['fit']);
    expect(cells('g4dn.xlarge')).toEqual(['no', 'ok', 'ok']);
    expect(cells('g5.xlarge')).toEqual(['tight', 'ok', 'ok']);
    expect(cells('p9.xlarge')).toEqual(['unknown', 'unknown', 'unknown']);
    expect(matrix.querySelector('tr[data-type="g5.xlarge"] td[data-fit="tight"]')?.textContent).toBe('여유 적음 7%');
    // the table of one version and its sort are the other view
    expect(container.querySelector('tbody tr[data-fit]')).toBeNull();
    expect(control(container, 'sort')).toBeNull();
  });

  it('has one column for a model typed by hand in that view', async () => {
    const { container } = await mount('/gpu?view=matrix&model=custom&params=7.6&bits=4');
    expect([...container.querySelectorAll('table[data-matrix] thead th[data-variant]')].map((th) => th.textContent)).toEqual(['직접 입력']);
  });

  it('counts the types without a GPU that could run a GGUF version, with a way to the finder', async () => {
    const { container } = await mount('/gpu?q=gguf-q4_k_m');
    const line = container.querySelector<HTMLElement>('[data-cpu]')!;
    expect(line.textContent).toContain('CPU 추론: 메모리 5 GiB 이상인 일반 타입 2개(추정)');
    expect(line.querySelector('a[data-to-find]')?.getAttribute('href')).toBe('/find?mem=5-&regions=iad');
    fireEvent.click(radio(container, 'region', 'all'));
    expect(container.querySelector('a[data-to-find]')?.getAttribute('href')).toBe('/find?mem=5-');
  });

  it('has no CPU line for a version that is not GGUF', async () => {
    const { container } = await mount('/gpu?q=awq');
    expect(container.querySelector('[data-cpu]')).toBeNull();
    cleanup();
    const typed = await mount('/gpu?model=custom&params=7.6&bits=4');
    expect(typed.container.querySelector('[data-cpu]')).toBeNull();
  });

  it('draws the price against the GPU memory, with the need as a line', async () => {
    const { container } = await mount();
    expect(container.querySelector('[data-chart="fit"]')).not.toBeNull();
    const props = last(charts.scatter);
    const data = props['data'] as Array<{ type: string; price: number; memGiB: number; verdict: string }>;
    expect(data.map((p) => p.type).sort()).toEqual(['g4dn.xlarge', 'g5.xlarge', 'g6.12xlarge', 'g6e.xlarge']);
    expect(data.find((p) => p.type === 'g6.12xlarge')).toMatchObject({ price: 2, memGiB: 96, verdict: '가능' });
    expect(data.find((p) => p.type === 'g4dn.xlarge')).toMatchObject({ price: 0.2, memGiB: 16, verdict: '불가' });
    expect((props['refLines'] as { y: number }).y).toBeCloseTo(22.4375, 6);
    expect(props['highlight']).toBe('가능');
    // g6e.2xlarge has no price and p9.xlarge no GPU memory
    expect(container.querySelector('[data-undrawn]')?.textContent).toBe('가격이나 GPU 메모리 값이 없는 타입 2개는 그리지 않았습니다');
  });

  it('follows the region: its types, its prices', async () => {
    const { container } = await mount();
    fireEvent.click(radio(container, 'region', 'icn'));
    expect(query()).toEqual({ region: 'icn' });
    expect(rowTypes(container)).toEqual(['g6e.xlarge', 'g5.xlarge']);
    expect(cell(container, 'g6e.xlarge', 'price-icn').textContent).toBe('0.7000');
    expect(cell(container, 'g6e.xlarge', 'type').querySelector('a')?.getAttribute('href')).toBe('/?open=g6e.xlarge&mode=gpu&region=icn');
  });

  it('puts every region side by side, with the price and the score of each', async () => {
    const { container } = await mount('/gpu?region=all');
    const heads = [...container.querySelectorAll('thead th')].map((th) => th.textContent);
    expect(heads).toContain('IAD 최저가');
    expect(heads).toContain('ICN 점수');
    expect(container.querySelector('thead [data-col="savings"]')).toBeNull();
    expect(cell(container, 'g6e.xlarge', 'price-iad').textContent).toBe('0.9000');
    expect(cell(container, 'g6e.xlarge', 'price-icn').textContent).toBe('0.7000');
    // not offered there
    expect(cell(container, 'g6.12xlarge', 'price-icn').textContent).toBe('-');
  });

  it('keeps the verdict and says so when a region did not answer', async () => {
    const { container } = await mount('/gpu?region=all', { [snapshotPath(ICN.code)]: error(503, 'snapshot-not-ready') });
    expect(container.querySelector('[data-missing]')?.textContent).toContain('ICN');
    expect(container.querySelector('[data-missing]')?.textContent).toContain('아직 수집한 데이터가 없습니다');
    expect(fits(container)).toMatchObject({ 'g6e.xlarge': 'ok', 'g5.xlarge': 'tight' });
    expect(cell(container, 'g6e.xlarge', 'price-icn').textContent).toBe('-');
    expect(cell(container, 'g6e.xlarge', 'price-iad').textContent).toBe('0.9000');
  });

  it('says what the list waits for while the region has not answered', async () => {
    const { container } = await mount('/gpu', { [snapshotPath(IAD.code)]: error(503, 'snapshot-not-ready') });
    expect(container.querySelector('tbody tr[data-fit]')).toBeNull();
    expect(container.querySelector('[data-wait]')?.textContent).toBe('아직 수집한 데이터가 없습니다');
    expect(container.querySelector('[data-count]')?.textContent).toBe('');
    expect(need(container)).toContain('22.44 GiB');
  });

  it('shows one region at a time on a narrow screen, with fewer columns', async () => {
    stubMedia(() => true);
    const { container } = await mount('/gpu?region=all');
    expect(radio(container, 'region', 'all')).toBeNull();
    expect(radio(container, 'region', 'iad').checked).toBe(true);
    expect([...container.querySelectorAll('thead th')].map((th) => th.getAttribute('data-col'))).toEqual(['type', 'fit', 'headroom', 'price-iad', 'score-iad']);
  });

  it('reads an address it cannot use as the defaults', async () => {
    const { container } = await mount('/gpu?model=x/none&q=zz&ctx=0&conc=0&view=zz&sort=zz&region=zz&params=-1&bits=0');
    expect(control<HTMLSelectElement>(container, 'model').value).toBe('z/alpha-7b');
    expect(radio(container, 'q', 'orig').checked).toBe(true);
    expect(control<HTMLInputElement>(container, 'ctx').value).toBe('8192');
    expect(control<HTMLInputElement>(container, 'conc').value).toBe('1');
    expect(need(container)).toContain('22.44 GiB');
    expect(rowTypes(container)[0]).toBe('g6e.xlarge');
    cleanup();
    const huge = await mount('/gpu?ctx=1e9&model=custom&params=1e9&bits=-4');
    expect(huge.container.querySelector('[data-need-hint]')).not.toBeNull();
  });

  it('says what the verdict is and what it does not check, under the table', async () => {
    const { container } = await mount();
    const notes = container.querySelector<HTMLElement>('[data-notes]')!;
    expect(notes.textContent).toContain('추정');
    expect(notes.textContent).toContain('양자화 형식과 GPU 세대의 호환 여부는 확인하지 않았습니다');
    expect(notes.querySelector('[data-skipped]')?.textContent).toContain('1개');
    cleanup();
    const none = await mount('/gpu', { [MODELS_PATH]: models({ skipped: [] }) });
    expect(none.container.querySelector('[data-skipped]')).toBeNull();
  });

  it('says so when the instance catalog did not load', async () => {
    const { container } = await mount('/gpu', { [CATALOG_PATH]: error(500, 'internal') });
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('데이터를 불러오지 못했습니다');
    expect(container.querySelector('table')).toBeNull();
    cleanup();
    const early = await mount('/gpu', { [CATALOG_PATH]: error(503, 'catalog-not-ready') });
    expect(early.container.querySelector('[role="status"]')?.textContent).toBe('아직 수집한 데이터가 없습니다');
  });

  it('reads in English', async () => {
    for (const url of ['/gpu?q=gguf-q4_k_m&ctx=65536', '/gpu?view=matrix&model=b/beta-9b', '/gpu?model=custom']) {
      const { container } = await mount(url, { [snapshotPath(ICN.code)]: error(503, 'snapshot-not-ready') }, { lang: 'en' });
      expect(container.querySelector('[data-view="gpu"]')).not.toBeNull();
      expect(container.textContent).not.toMatch(/[\u3131-\uD79D]/);
      for (const node of container.querySelectorAll('[title], [aria-label], [placeholder]')) {
        for (const name of ['title', 'aria-label', 'placeholder']) expect(node.getAttribute(name) ?? '').not.toMatch(/[\u3131-\uD79D]/);
      }
      cleanup();
    }
    const { container } = await mount('/gpu', { [MODELS_PATH]: error(503, 'models-not-ready') }, { lang: 'en' });
    expect(container.textContent).not.toMatch(/[\u3131-\uD79D]/);
    expect(container.querySelector('[data-models-state="notReady"]')).not.toBeNull();
  });
});

describe('GpuView memory need by quantization', () => {
  const PDX = REGIONS[1]!;
  const needs = (root: HTMLElement) => root.querySelector<HTMLElement>('[data-panel="needs"]');
  const bars = () => last(charts.bars);
  const values = () => (bars()['data'] as Array<{ gib: number }>).map((bar) => bar.gib);
  const click = (datum: unknown) => act(() => (bars()['onClick'] as (event: { datum: unknown }) => void)({ datum }));

  it('draws a bar for every version of a model that has two or more, under the need', async () => {
    const { container } = await mount();
    const box = needs(container)!;
    expect(box.querySelector('h2, h3')?.textContent).toBe('양자화별 필요 메모리(추정)');
    expect(box.querySelector('[data-chart="needs"]')).not.toBeNull();
    expect(container.querySelector('[data-need]')!.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(box.compareDocumentPosition(container.querySelector('table')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    expect(bars()['data']).toEqual([
      { id: 'orig', label: 'BF16', gib: 22.44 },
      { id: 'awq', label: 'AWQ 4bit', gib: 7.04 },
      { id: 'gguf-q4_k_m', label: 'Q4_K_M', gib: 4.84 },
    ]);
    expect(bars()).toMatchObject({ x: 'label', y: 'gib', height: 200, animate: false });
    expect(bars()['ariaLabel']).toBe('Alpha 7B의 양자화별 필요 메모리 추정값, 단위 GiB');
    expect(box.textContent).toContain('GiB');
    expect(box.textContent).toContain('가로선은 GPU 한 개의 메모리입니다');
  });

  it('draws a line across for the memory of one GPU of the types the regions on screen offer', async () => {
    // us-east-1: A10G and L4 have 24 GiB each, T4 16; the 45 GiB of the L40S is past the range of the bars
    await mount();
    expect(bars()['annotations']).toEqual([
      { type: 'line', y: 16, label: 'GPU 1개 16 GiB' },
      { type: 'line', y: 24, label: 'GPU 1개 24 GiB' },
    ]);
    cleanup();
    await mount(`/gpu?region=${ICN.short}`);
    expect(bars()['annotations']).toEqual([{ type: 'line', y: 24, label: 'GPU 1개 24 GiB' }]);
  });

  it('draws the bars without a line, and says so, where no type on screen has a GPU in their range', async () => {
    const { container } = await mount(`/gpu?region=${PDX.short}`);
    const box = needs(container)!;
    expect(values()).toEqual([22.44, 7.04, 4.84]);
    expect(bars()['annotations']).toEqual([]);
    expect(box.textContent).not.toContain('가로선은 GPU 한 개의 메모리입니다');
    expect(box.textContent).toContain('가로선을 표시하지 않았습니다');
  });

  it('is not there for a size typed by hand, or for a model with one version', async () => {
    const typed = await mount('/gpu?model=custom&params=7.6&bits=4');
    expect(need(typed.container)).not.toBe('');
    expect(needs(typed.container)).toBeNull();
    cleanup();
    const one = await mount('/gpu?model=b/beta-9b');
    expect(need(one.container)).not.toBe('');
    expect(needs(one.container)).toBeNull();
    expect(charts.bars.length).toBe(0);
  });

  it('changes the bars with the context', async () => {
    const { container } = await mount();
    expect(values()).toEqual([22.44, 7.04, 4.84]);
    await type(control<HTMLInputElement>(container, 'ctx'), '32768');
    expect(values()).toEqual([23.75, 8.35, 6.15]);
  });

  it('marks the bar of the version on screen', async () => {
    await mount();
    expect(bars()['highlight']).toBe('BF16');
    cleanup();
    await mount('/gpu?q=gguf-q4_k_m');
    expect(bars()['highlight']).toBe('Q4_K_M');
  });

  it('chooses the version of a bar that is clicked, as the quantization control does', async () => {
    const { container } = await mount();
    click({ id: 'awq', label: 'AWQ 4bit', gib: 7.04 });
    expect(query()).toEqual({ q: 'awq' });
    expect(radio(container, 'q', 'awq').checked).toBe(true);
    expect(bars()['highlight']).toBe('AWQ 4bit');
    expect(need(container)).toContain('7.04 GiB');
    // the first version is what the address means without q
    click({ id: 'orig', label: 'BF16', gib: 22.44 });
    expect(query()).toEqual({});
    // a click that carries no bar changes nothing
    click(null);
    expect(query()).toEqual({});
    expect(container.textContent).toContain('막대를 누르면 그 양자화를 선택합니다');
  });

  it('reads in English, the names of the lines too', async () => {
    const { container } = await mount('/gpu', {}, { lang: 'en' });
    const box = needs(container)!;
    expect(box.querySelector('h2, h3')?.textContent).toBe('Memory need by quantization (estimate)');
    expect(box.textContent).not.toMatch(/[\u3131-\uD79D]/);
    expect(JSON.stringify([bars()['ariaLabel'], bars()['annotations']])).not.toMatch(/[\u3131-\uD79D]/);
    expect(bars()['annotations']).toEqual([
      { type: 'line', y: 16, label: 'One GPU, 16 GiB' },
      { type: 'line', y: 24, label: 'One GPU, 24 GiB' },
    ]);
  });
});
