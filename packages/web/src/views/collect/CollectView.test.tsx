import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { act } from 'react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { REGIONS, type JobStatus, type ModelCatalog, type ScoreRolloutStatus, type StatusResponse } from '@spot-monitor/shared';
import { resetBrowser, stubApi } from '../../testing/dom.js';

const A = REGIONS[0]!;
const B = REGIONS[1]!;
/** the time on the clock of these tests */
const NOW = 1_797_675_600;
const STATUS_PATH = '/api/status';
const MODELS_PATH = '/api/catalog/models';
const MODELS: ModelCatalog = {
  builtAt: NOW - 7200,
  models: [
    { id: 'a/one', name: 'One', params: 7e9, arch: null, gated: false, fetchedAt: NOW - 7200, variants: [{ id: 'orig', label: 'BF16', format: 'safetensors', repo: 'a/one', bytes: 14e9, bitsPerParam: 16 }] },
    { id: 'b/two', name: 'Two', params: 9e9, arch: null, gated: true, fetchedAt: NOW - 7200, variants: [{ id: 'orig', label: 'BF16', format: 'safetensors', repo: 'b/two', bytes: 18e9, bitsPerParam: 16 }] },
  ],
  skipped: [
    { repo: 'x/gone', reason: 'not-found' },
    { repo: 'y/empty', reason: 'no-weights' },
  ],
};

const job = (name: string, region: string, over: Partial<JobStatus> = {}): JobStatus => ({
  job: name,
  region,
  okAt: null,
  count: null,
  errAt: null,
  err: null,
  expectedIntervalSec: 600,
  ...over,
});
const scores = (over: Partial<ScoreRolloutStatus> = {}): ScoreRolloutStatus => ({
  active: 61,
  pending: 160,
  skipped: 14,
  total: 235,
  intervalSec: 1800,
  lastLimitErrAt: null,
  gpuAllActiveAt: null,
  ...over,
});
/** three jobs in order, one late, one failed, one that never ran: the order of the API (by name) */
const JOBS: JobStatus[] = [
  job('advisor', 'all', { okAt: NOW - 3600, count: 4980, expectedIntervalSec: 21600 }),
  job('backfill', A.code, { expectedIntervalSec: 0 }),
  job('catalog', A.code, { okAt: NOW - 7200, count: 1394, expectedIntervalSec: 86400 }),
  job('prices', A.code, { okAt: NOW - 300, count: 12345 }),
  job('prices', B.code, { okAt: NOW - 4000, count: 11000, errAt: NOW - 120, err: 'ThrottlingException: Rate exceeded' }),
  job('scores', 'all', { okAt: NOW - 3 * 3600, count: 235, expectedIntervalSec: 1800 }),
];
const status = (over: Partial<StatusResponse> = {}): StatusResponse => ({ now: NOW, jobs: JOBS, scores: scores(), ...over });
const error = (code: number) => () => new Response(JSON.stringify({ error: 'internal' }), { status: code, headers: { 'content-type': 'application/json' } });

const flush = async () => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
};
const pass = async (sec: number) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(sec * 1000);
  });
};

async function mount(answer: unknown = status(), opts: { lang?: 'ko' | 'en'; models?: unknown } = {}) {
  vi.resetModules();
  resetBrowser('/collect');
  if (opts.lang) localStorage.setItem('sm.lang', opts.lang);
  // a test changes what the server answers by assigning to `answers.current`
  const answers = { current: answer };
  const asked = stubApi({
    [STATUS_PATH]: () => {
      const now = answers.current;
      return typeof now === 'function' ? (now as () => Response)() : new Response(JSON.stringify(now), { status: 200, headers: { 'content-type': 'application/json' } });
    },
    ...(opts.models === undefined ? {} : { [MODELS_PATH]: opts.models }),
  });
  const { CollectView } = await import('./CollectView.js');
  const view = render(<CollectView />);
  await flush();
  return { ...view, asked, answers };
}

/** the requests for the status alone: the screen also asks for the model catalog, once an hour */
const statusAsks = (asked: string[]) => asked.filter((path) => path === STATUS_PATH);

const row = (root: HTMLElement, name: string, region: string) => {
  const found = root.querySelector<HTMLElement>(`tr[data-job="${name}"][data-region="${region}"]`);
  if (!found) throw new Error(`no row for ${name} in ${region}`);
  return found;
};
/** the region header of a row; the job header of a group sits in its first row too */
const regionHead = (tr: HTMLElement) => {
  const found = tr.querySelector<HTMLElement>('th[scope="row"]');
  if (!found) throw new Error('no region header');
  return found;
};
const cell = (tr: HTMLElement, col: string) => tr.querySelector(`[data-col="${col}"]`)?.textContent;
const group = (root: HTMLElement, name: string) => {
  const found = root.querySelector<HTMLElement>(`tbody[data-job="${name}"] th[scope="rowgroup"]`);
  if (!found) throw new Error(`no group for ${name}`);
  return found;
};
const count = (root: HTMLElement, name: string) => root.querySelector(`[data-health-counts] [data-stat="${name}"]`)?.textContent;
const scoreFact = (root: HTMLElement, name: string) => root.querySelector(`[data-scores] [data-stat="${name}"]`)?.textContent;

beforeAll(() => void vi.useFakeTimers());
afterAll(() => void vi.useRealTimers());
beforeAll(() => void vi.setSystemTime(NOW * 1000));
afterEach(() => {
  cleanup();
  vi.setSystemTime(NOW * 1000);
  vi.unstubAllGlobals();
});

describe('CollectView', () => {
  it('has a table row per job and region with the last success, the count and the health as text', async () => {
    const { container, asked } = await mount();
    expect(statusAsks(asked)).toEqual([STATUS_PATH]);
    expect(asked).toContain(MODELS_PATH);
    expect(container.querySelectorAll('tr[data-job][data-region]')).toHaveLength(6);

    const prices = row(container, 'prices', A.code);
    // the code as the index strip and the status table write it
    expect(regionHead(prices).textContent).toBe(`${A.short.toUpperCase()} ${A.ko}`);
    expect(cell(prices, 'health')).toBe('정상');
    expect(cell(prices, 'okAt')).toBe('5분 전');
    expect(cell(prices, 'count')).toBe('12,345');
    expect(prices.querySelector('[data-col="okAt"] time')?.getAttribute('datetime')).toBe(new Date((NOW - 300) * 1000).toISOString());
  });

  it('puts the jobs and the score configurations in a panel each, named by its heading', async () => {
    const { container } = await mount();
    const jobs = container.querySelector<HTMLElement>('section[data-panel="jobs"]');
    const scoring = container.querySelector<HTMLElement>('section[data-panel="scores"]');
    expect(jobs?.querySelectorAll('tr[data-job][data-region]')).toHaveLength(6);
    expect(scoring?.querySelector('[data-scores]')).not.toBeNull();
    const named = (panel: HTMLElement | null | undefined) => document.getElementById(panel?.getAttribute('aria-labelledby') ?? '');
    expect(named(jobs)?.tagName).toBe('H2');
    expect(named(jobs)?.textContent).toBe('수집 작업');
    expect(named(scoring)?.textContent).toBe('placement score 요청 구성');
    // the counts and the time of the last answer stay above the panels
    expect(container.querySelector('[data-panel] [data-health-counts], [data-panel] [data-checked]')).toBeNull();
  });

  it('keeps the panel of the jobs when no job has run yet', async () => {
    const { container } = await mount(status({ jobs: [] }));
    const jobs = container.querySelector<HTMLElement>('section[data-panel="jobs"]');
    expect(jobs?.querySelector('table')).toBeNull();
    expect(jobs?.textContent).toContain('수집 작업');
  });

  it('shows the error text of a failed job in the row under it, tied to its region', async () => {
    const { container } = await mount();
    const failed = row(container, 'prices', B.code);
    expect(cell(failed, 'health')).toBe('실패');
    expect(cell(failed, 'okAt')).toBe('1시간 전');

    const detail = failed.nextElementSibling as HTMLElement;
    expect(detail.matches('tr[data-error]')).toBe(true);
    expect(detail.textContent).toContain('마지막 오류');
    expect(detail.textContent).toContain('2분 전');
    expect(detail.textContent).toContain('ThrottlingException: Rate exceeded');
    const headers = detail.querySelector('td')?.getAttribute('headers')?.split(' ') ?? [];
    expect(headers).toContain(regionHead(failed).id);
    expect(headers).toContain(group(container, 'prices').id);
  });

  it('has no error row for a job without an error', async () => {
    const { container } = await mount();
    expect(row(container, 'prices', A.code).nextElementSibling?.matches('tr[data-error]')).toBe(false);
    expect(container.querySelectorAll('tr[data-error]')).toHaveLength(1);
  });

  it('keeps the last error of a job that succeeded since, as healthy', async () => {
    const jobs = [job('prices', A.code, { okAt: NOW - 60, count: 10, errAt: NOW - 86400 * 3, err: 'RequestLimitExceeded: slow down' })];
    const { container } = await mount(status({ jobs }));
    const recovered = row(container, 'prices', A.code);
    expect(cell(recovered, 'health')).toBe('정상');
    expect(recovered.dataset['health']).toBe('ok');
    expect(recovered.nextElementSibling?.textContent).toContain('RequestLimitExceeded: slow down');
    expect(recovered.nextElementSibling?.textContent).toContain('3일 전');
  });

  it('says how long ago a late job last succeeded', async () => {
    const { container } = await mount();
    const late = row(container, 'scores', 'all');
    expect(cell(late, 'health')).toBe('지연');
    expect(cell(late, 'okAt')).toBe('3시간 전');
    expect(regionHead(late).textContent).toBe('전체 리전');
  });

  it('shows a job that never ran without a time and without a count', async () => {
    const { container } = await mount();
    const never = row(container, 'backfill', A.code);
    expect(cell(never, 'health')).toBe('실행 전');
    expect(cell(never, 'okAt')).toBe('-');
    expect(cell(never, 'count')).toBe('-');
    expect(never.textContent).not.toMatch(/NaN|undefined|null/);
  });

  it('names each job once, with how often it runs', async () => {
    const { container } = await mount();
    expect([...container.querySelectorAll<HTMLElement>('tbody[data-job]')].map((body) => body.dataset['job'])).toEqual(['prices', 'scores', 'advisor', 'catalog', 'backfill']);
    expect(group(container, 'prices').textContent).toBe('Spot 가격 10분마다');
    // a heading row of its own over the four columns of its regions
    expect(group(container, 'prices').getAttribute('colspan')).toBe('4');
    expect(group(container, 'prices').parentElement?.matches('tr[data-group]')).toBe(true);
    expect(container.querySelectorAll('thead th')).toHaveLength(4);
    expect(group(container, 'scores').textContent).toBe('placement score 30분마다');
    expect(group(container, 'advisor').textContent).toBe('중단 빈도 6시간마다');
    expect(group(container, 'catalog').textContent).toBe('카탈로그 24시간마다');
    expect(group(container, 'backfill').textContent).toBe('가격 이력 첫 적재 요청할 때만 실행');
  });

  it('shows a job it has no name for under the name of the API', async () => {
    const { container } = await mount(status({ jobs: [job('sweep', 'all', { okAt: NOW - 60, count: 12, expectedIntervalSec: 86400 })] }));
    expect(group(container, 'sweep').textContent).toBe('sweep 24시간마다');
  });

  it('names the job that collects the model catalog', async () => {
    const { container } = await mount(status({ jobs: [job('models', 'all', { okAt: NOW - 60, count: 30, expectedIntervalSec: 86400 })] }));
    expect(group(container, 'models').textContent).toBe('모델 카탈로그 24시간마다');
  });

  it('counts the jobs of each health above the table', async () => {
    const { container } = await mount();
    expect(count(container, 'ok')).toBe('3');
    expect(count(container, 'late')).toBe('1');
    expect(count(container, 'failed')).toBe('1');
    expect(count(container, 'never')).toBe('1');
  });

  it('turns a job late as time passes without a new success', async () => {
    const { container } = await mount();
    expect(cell(row(container, 'prices', A.code), 'health')).toBe('정상');
    await pass(1560);
    expect(cell(row(container, 'prices', A.code), 'health')).toBe('지연');
    expect(cell(row(container, 'prices', A.code), 'okAt')).toBe('31분 전');
  });

  it('shows the score configurations by state, their total and the current interval in minutes', async () => {
    const { container } = await mount();
    expect(screen.getByRole('heading', { level: 2, name: 'placement score 요청 구성' })).toBeTruthy();
    expect(scoreFact(container, 'active')).toBe('61');
    expect(scoreFact(container, 'pending')).toBe('160');
    expect(scoreFact(container, 'skipped')).toBe('14');
    expect(scoreFact(container, 'total')).toBe('235');
    expect(scoreFact(container, 'interval')).toBe('30분');
    expect(screen.getByRole('img', { name: '요청 구성 235개 중 수집 중 61개, 수집 대기 160개, 수집 안 함 14개' })).toBeTruthy();
  });

  it('shows the last limit error and the time every GPU configuration was collecting only when they are set', async () => {
    const first = await mount();
    expect(scoreFact(first.container, 'lastLimitErr')).toBeUndefined();
    expect(scoreFact(first.container, 'gpuAllActive')).toBeUndefined();
    expect(first.container.textContent).not.toContain('마지막 한도 오류');
    cleanup();

    const { container } = await mount(status({ scores: scores({ lastLimitErrAt: NOW - 7200, gpuAllActiveAt: NOW - 86400 * 2 }) }));
    expect(scoreFact(container, 'lastLimitErr')).toBe('2시간 전');
    expect(scoreFact(container, 'gpuAllActive')).toBe('2일 전');
    expect(container.textContent).toContain('마지막 한도 오류');
  });

  it('shows a longer interval in hours and draws no bar without configurations', async () => {
    const { container } = await mount(status({ scores: scores({ active: 0, pending: 0, skipped: 0, total: 0, intervalSec: 21600 }) }));
    expect(scoreFact(container, 'interval')).toBe('6시간');
    expect(scoreFact(container, 'total')).toBe('0');
    expect(screen.queryByRole('img')).toBeNull();
  });

  it('says that the status did not load, with no table, and asks again on request', async () => {
    const { container, asked, answers } = await mount(error(500));
    expect(screen.getByRole('alert').textContent).toContain('수집 상태를 불러오지 못했습니다');
    expect(container.querySelector('table')).toBeNull();
    expect(container.querySelector('[data-scores]')).toBeNull();

    answers.current = status();
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    await flush();
    expect(statusAsks(asked)).toEqual([STATUS_PATH, STATUS_PATH]);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(container.querySelectorAll('tr[data-job][data-region]')).toHaveLength(6);
  });

  it('says it is loading before the first answer', async () => {
    let answer: (response: Response) => void = () => {};
    const waiting = () => new Promise<Response>((resolve) => (answer = resolve)) as unknown as Response;
    const { container } = await mount(waiting);
    expect(container.textContent).toContain('불러오는 중');
    expect(container.querySelector('table')).toBeNull();
    answer(new Response(JSON.stringify(status()), { status: 200, headers: { 'content-type': 'application/json' } }));
    await flush();
    expect(container.querySelector('table')).not.toBeNull();
  });

  it('asks again every 30 seconds and shows the new answer', async () => {
    const { container, asked, answers } = await mount();
    answers.current = status({ jobs: [job('prices', A.code, { okAt: NOW + 20, count: 12400 })] });
    await pass(29);
    expect(statusAsks(asked)).toHaveLength(1);
    await pass(1);
    expect(statusAsks(asked)).toEqual([STATUS_PATH, STATUS_PATH]);
    expect(container.querySelectorAll('tr[data-job][data-region]')).toHaveLength(1);
    expect(cell(row(container, 'prices', A.code), 'count')).toBe('12,400');
  });

  it('keeps the last status when a later request fails, and says so', async () => {
    const { container, answers } = await mount();
    answers.current = error(502);
    await pass(30);
    expect(screen.getByRole('alert').textContent).toContain('수집 상태를 불러오지 못했습니다');
    expect(container.querySelectorAll('tr[data-job][data-region]')).toHaveLength(6);
    expect(cell(row(container, 'prices', A.code), 'count')).toBe('12,345');

    answers.current = status();
    await pass(30);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says when it last got the status', async () => {
    const { container } = await mount();
    const checked = container.querySelector('[data-checked] time');
    expect(checked?.getAttribute('datetime')).toBe(new Date(NOW * 1000).toISOString());
  });

  it('says so when no job has run yet, in place of an empty table', async () => {
    const { container } = await mount(status({ jobs: [] }));
    expect(container.textContent).toContain('아직 실행한 수집 작업이 없습니다');
    expect(container.querySelector('table')).toBeNull();
    expect(container.querySelector('[data-health-counts]')).toBeNull();
    expect(scoreFact(container, 'total')).toBe('235');
  });

  it('shows when the model catalog was collected, how many models it has and what was left out', async () => {
    const { container } = await mount(status(), { models: MODELS });
    const panel = container.querySelector<HTMLElement>('[data-panel="models"]')!;
    expect(panel.querySelector('h2')?.textContent).toBe('모델 카탈로그');
    expect(panel.querySelector('[data-stat="models"]')?.textContent).toBe('2');
    expect(panel.querySelector('[data-stat="builtAt"] time')?.getAttribute('datetime')).toBe(new Date((NOW - 7200) * 1000).toISOString());
    const left = panel.querySelector<HTMLElement>('[data-skipped]')!;
    expect(left.textContent).toContain('제외한 저장소');
    expect([...left.querySelectorAll('[data-repo]')].map((node) => node.textContent)).toEqual(['x/gone', 'y/empty']);
  });
  it('has no line of repositories when none was left out', async () => {
    const { container } = await mount(status(), { models: { ...MODELS, skipped: [] } });
    expect(container.querySelector('[data-panel="models"] [data-stat="models"]')?.textContent).toBe('2');
    expect(container.querySelector('[data-skipped]')).toBeNull();
  });
  it('says the model catalog did not load when the answer is not a catalog', async () => {
    for (const answer of [{ models: 3 }, { builtAt: NOW, models: MODELS.models }, { ...MODELS, models: [{ id: 'a/b' }] }]) {
      const { container } = await mount(status(), { models: answer });
      expect(container.querySelector('[data-panel="models"]')?.textContent).toContain('모델 카탈로그를 불러오지 못했습니다');
      expect(container.querySelector('[data-panel="models"] [data-stat]')).toBeNull();
      // the rest of the screen is there
      expect(container.querySelector('tr[data-job]')).not.toBeNull();
      cleanup();
    }
  });
  it('says so while the model catalog has not been collected, and when it did not load', async () => {
    const early = await mount(status(), { models: error(503) });
    expect(early.container.querySelector('[data-panel="models"]')?.textContent).toContain('모델 카탈로그를 아직 수집하지 않았습니다');
    cleanup();
    const failed = await mount(status(), { models: error(500) });
    expect(failed.container.querySelector('[data-panel="models"]')?.textContent).toContain('모델 카탈로그를 불러오지 못했습니다');
    // the status itself loaded: nothing here is an alert
    expect(failed.container.querySelector('[role="alert"]')).toBeNull();
    expect(failed.container.querySelector('[data-panel="models"] [data-stat]')).toBeNull();
  });
  it('reads in English', async () => {
    const { container } = await mount(status(), { lang: 'en' });
    expect(cell(row(container, 'prices', A.code), 'health')).toBe('Healthy');
    expect(cell(row(container, 'prices', B.code), 'health')).toBe('Failed');
    expect(cell(row(container, 'scores', 'all'), 'health')).toBe('Late');
    expect(cell(row(container, 'backfill', A.code), 'health')).toBe('Not run yet');
    expect(group(container, 'prices').textContent).toBe('Spot prices every 10 minutes');
    expect(group(container, 'backfill').textContent).toBe('Price history backfill runs on request only');
    expect(regionHead(row(container, 'prices', A.code)).textContent).toContain(A.en);
    expect(scoreFact(container, 'interval')).toBe('30 minutes');
  });
  it('says how much the chatbot was used today when the status has it', async () => {
    const { container } = await mount(status({ chat: { enabled: true, day: '2026-12-21', questions: 3, limit: 2000, calls: 5 } }));
    const line = container.querySelector('[data-chat-usage]');
    expect(line?.textContent).toBe('오늘 챗봇 질문 3건 (한도 2,000건), 모델 호출 5회');
    expect(line?.closest('table')).toBeNull();
  });
  it('has no line about the chatbot when the status does not have it', async () => {
    const { container } = await mount();
    expect(container.querySelector('[data-chat-usage]')).toBeNull();
  });
  it('says the use of the chatbot in English', async () => {
    const { container } = await mount(status({ chat: { enabled: true, day: '2026-12-21', questions: 1234, limit: 2000, calls: 2100 } }), { lang: 'en' });
    expect(container.querySelector('[data-chat-usage]')?.textContent).toBe('Chatbot questions today: 1,234 (limit 2,000), model calls: 2,100');
  });
});

describe('CollectView forecast', () => {
  it('names the forecast job', async () => {
    const { container } = await mount(status({ jobs: [job('forecast', A.code, { okAt: NOW - 60, count: 4400, expectedIntervalSec: 3600 })] }));
    expect(group(container, 'forecast').textContent).toBe('예측 1시간마다');
  });

  it('counts the explanation calls of the day against the limit, with the forecast time of each Region', async () => {
    const { container } = await mount(status({ forecast: { day: '2026-12-19', used: 12, limit: 300, generatedAt: { [A.code]: NOW - 1800, [B.code]: null } } }));
    const panel = container.querySelector<HTMLElement>('[data-panel="forecast"]')!;
    expect(panel.querySelector('[data-forecast-usage]')?.textContent).toBe('오늘 예측 설명 12건 (한도 300건)');
    expect(panel.querySelector('[data-forecast-usage]')?.textContent).not.toContain(' / ');
    expect(panel.querySelector(`[data-forecast-at="${A.code}"]`)?.textContent).not.toBe('-');
    expect(panel.querySelector(`[data-forecast-at="${B.code}"]`)?.textContent).toBe('-');
  });

  it('shows no forecast panel for a server that sends no count', async () => {
    const { container } = await mount(status());
    expect(container.querySelector('[data-panel="forecast"]')).toBeNull();
  });
});
