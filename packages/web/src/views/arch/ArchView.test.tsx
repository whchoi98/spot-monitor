import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { HOME_REGION, PATH_STEPS, REGIONS, en, ko, type ForecastAccuracy, type ForecastSummary, type MessageKey } from '@spot-monitor/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resetBrowser, stubApi } from '../../testing/dom.js';
import { FLOWS, FLOW_IDS } from './flows.js';
import { NODES } from './map.js';

const NOW = 1_797_675_600;
const job = (name: string, region: string | null, okAt: number | null, count = 10) => ({ job: name, region, okAt, count, errAt: null, err: null, expectedIntervalSec: 600 });
const STATUS = {
  now: NOW,
  jobs: [...REGIONS.map((r) => job('prices', r.code, NOW - 300)), job('forecast', null, NOW - 1200, 18_127)],
  scores: { active: 1, pending: 2, skipped: 0, total: 3, intervalSec: 1800, lastLimitErrAt: null, gpuAllActiveAt: null },
};

const TYPE = 'g6e.4xlarge';
const AZ = `${HOME_REGION}a`;
const FORECAST_PATH = `/api/forecast?type=${TYPE}&region=${HOME_REGION}`;
const SERIES_PATH = `/api/series?kind=price&region=${HOME_REGION}&type=${TYPE}&days=14`;
const error = (over: Partial<ForecastAccuracy>): ForecastAccuracy => ({ horizon: '24h', scope: 'own', n: 120, backtestN: 0, mape: 1.1, mapePrev: 1.7, mapeAvg7: 5.4, hitRate: 0.8, ...over });
const summary = (over: Partial<ForecastSummary> = {}): ForecastSummary => ({
  type: TYPE, region: HOME_REGION, model: 'chronos-3-base@b65dbfd2', generatedAt: NOW,
  price: { azs: [{ az: AZ, azId: 'x-az1', last: 1, avg7: 1, historyDays: 90, horizons: [], path: PATH_STEPS.map((step) => ({ step, low: 0.8, mid: 1, high: 1.2345 })) }], lowestAz: AZ, skipped: [] },
  score: null, scoreMissing: 'no-config', explanation: null,
  accuracy: { price: [error({}), error({ horizon: '7d', mape: 6.9, mapePrev: 7.9, mapeAvg7: 9.8 })], score: [error({ mape: 14.1, mapePrev: 13.3, mapeAvg7: 25.1, scope: 'group' })] },
  ...over,
});
const DATA = {
  '/api/status': STATUS,
  [FORECAST_PATH]: { forecast: summary(), usage: { day: '2026-12-19', used: 0, limit: 300 }, profile: null, explainCacheSec: 1 },
  [SERIES_PATH]: { kind: 'price', region: HOME_REGION, type: TYPE, days: 14, series: [{ az: AZ, points: [[NOW - 20 * 86_400, 0.9], [NOW - 86_400, 1]] }] },
};

async function mount(url = '/architecture', answers: Record<string, unknown> = { '/api/status': STATUS }) {
  vi.resetModules();
  vi.useFakeTimers({ toFake: ['Date'], now: NOW * 1000 });
  resetBrowser(url);
  const asked = stubApi(answers);
  const { ArchView } = await import('./ArchView.js');
  const view = render(<ArchView />);
  // the answers of the first requests
  await act(async () => {
    await new Promise((done) => setTimeout(done, 0));
  });
  return { ...view, asked };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const root = () => document.querySelector<HTMLElement>('[data-view="arch"]')!;
const flowPanel = () => document.querySelector<HTMLElement>('[data-panel="flow"]')!;
const lit = () => [...flowPanel().querySelectorAll('[data-node][data-lit]')].map((el) => el.getAttribute('data-node')).sort();
const stepButton = (id: string) => flowPanel().querySelector<HTMLButtonElement>(`[data-step="${id}"]`)!;
const detail = () => flowPanel().querySelector<HTMLElement>('[data-detail]')!;

describe('the flow panel', () => {
  it('opens on the first flow, whole: every component of it is lit and nothing plays', async () => {
    await mount();
    expect(flowPanel().querySelectorAll('[data-node]')).toHaveLength(Object.keys(NODES).length);
    expect(lit()).toEqual(['alb', 'api', 'browser', 'cf', 'ddb', 's3']);
    expect(detail().textContent).toContain(ko['arch.flow.view.text']);
    expect(flowPanel().querySelector('[data-step][aria-pressed="true"]')).toBeNull();
  });
  it('puts the chosen flow in the address and lights its components', async () => {
    await mount();
    fireEvent.click(screen.getByRole('radio', { name: ko['arch.flow.forecast'] }));
    expect(location.search).toBe('?flow=forecast');
    expect(lit()).toContain('chronos');
    expect(lit()).not.toContain('browser');
    expect(detail().textContent).toContain('매시간 모든 시계열의 7일 예측을');
  });
  it('opens the flow of the address, and the first one for a name that is not a flow', async () => {
    await mount('/architecture?flow=chat');
    expect(lit()).toContain('bedrock');
    cleanup();
    await mount('/architecture?flow=nope');
    expect((screen.getByRole('radio', { name: ko['arch.flow.view'] }) as HTMLInputElement).checked).toBe(true);
  });
  it('lights only the components of a chosen step, explains it and names them in words', async () => {
    await mount('/architecture?flow=forecast');
    fireEvent.click(stepButton('predict'));
    expect(lit()).toEqual(['chronos', 'fjob']);
    expect(stepButton('predict').getAttribute('aria-pressed')).toBe('true');
    expect(detail().textContent).toContain('1,024개');
    const names = within(detail()).getAllByRole('listitem').map((el) => el.textContent);
    expect(names).toEqual([ko['arch.node.fjob'], ko['arch.node.chronos']]);
    // the same step again: the whole flow
    fireEvent.click(stepButton('predict'));
    expect(lit().length).toBeGreaterThan(5);
  });
  it('lets go of the step when the flow changes', async () => {
    await mount();
    fireEvent.click(stepButton('memory'));
    fireEvent.click(screen.getByRole('radio', { name: ko['arch.flow.chat'] }));
    expect(flowPanel().querySelector('[data-step][aria-pressed="true"]')).toBeNull();
  });
  it('plays the steps from a button whose name says what it does next', async () => {
    await mount();
    fireEvent.click(within(flowPanel()).getByRole('button', { name: ko['arch.play'] }));
    expect(stepButton('page').getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(within(flowPanel()).getByRole('button', { name: ko['arch.pause'] }));
    expect(within(flowPanel()).getByRole('button', { name: ko['arch.play'] })).toBeTruthy();
  });
  it('stops all motion of the screen with one button, and starts it again', async () => {
    await mount();
    expect(root().getAttribute('data-motion')).toBe('on');
    fireEvent.click(screen.getByRole('button', { name: ko['arch.motion.off'] }));
    expect(root().getAttribute('data-motion')).toBe('off');
    fireEvent.click(screen.getByRole('button', { name: ko['arch.motion.on'] }));
    expect(root().getAttribute('data-motion')).toBe('on');
  });
  it('shows when the data was last collected and forecast', async () => {
    await mount();
    const live = flowPanel().querySelector('[data-live]')!;
    expect(live.querySelector('[data-live-at="prices"]')?.textContent).toContain('5분 전');
    expect(live.querySelector('[data-live-at="forecast"]')?.textContent).toContain('20분 전');
    expect(live.querySelector('[data-live-at="series"]')?.textContent).toContain('18,127');
  });
  it('keeps the drawing and the texts when the status cannot be read, and shows no value for it', async () => {
    await mount('/architecture', {});
    expect(flowPanel().querySelectorAll('[data-node]')).toHaveLength(Object.keys(NODES).length);
    expect(detail().textContent).toContain(ko['arch.flow.view.text']);
    for (const el of flowPanel().querySelectorAll('[data-live-at] dd')) expect(el.textContent).toBe('-');
  });
  it('reads only from addresses of this site, and asks no model', async () => {
    const { asked } = await mount();
    expect(asked.length).toBeGreaterThan(0);
    for (const path of asked) expect(path).toMatch(/^\/api\/(status|forecast\?|series\?)/);
  });
});

describe('the model panel', () => {
  const panel = () => document.querySelector<HTMLElement>('[data-panel="model"]')!;
  it('draws the stored forecast of a real price and says whose it is', async () => {
    await mount('/architecture', DATA);
    const figure = panel().querySelector('[data-figure]')!;
    expect(figure.getAttribute('data-real')).toBe('yes');
    expect(figure.querySelectorAll('[data-patch]')).toHaveLength(21);
    expect(panel().textContent).toContain(`서울 ${TYPE}, ${AZ}의 실제 Spot 가격과 저장된 예측입니다`);
    // the last values of the range
    for (const value of ['0.8000', '1.000', '1.234']) expect(figure.textContent).toContain(value);
  });
  it('draws a made-up shape, and says so, when there is no forecast', async () => {
    for (const answers of [{ '/api/status': STATUS }, { ...DATA, [FORECAST_PATH]: { ...DATA[FORECAST_PATH] as object, forecast: summary({ price: null }) } }]) {
      await mount('/architecture', answers);
      expect(panel().querySelector('[data-figure]')!.getAttribute('data-real')).toBe('no');
      expect(panel().textContent).toContain(ko['arch.model.sample']);
      // no number of a price that does not exist
      expect(panel().querySelector('[data-end]')).toBeNull();
      cleanup();
    }
  });
  it('marks the part of the drawing its step is about', async () => {
    await mount('/architecture', DATA);
    const figure = () => panel().querySelector('[data-figure]')!;
    expect(figure().getAttribute('data-stage')).toBe('all');
    for (const id of ['grid', 'patch', 'compute', 'range']) {
      fireEvent.click(panel().querySelector(`[data-step="${id}"]`)!);
      expect(figure().getAttribute('data-stage')).toBe(id);
    }
  });
  it('plays apart from the flow panel', async () => {
    await mount('/architecture', DATA);
    fireEvent.click(within(panel()).getByRole('button', { name: ko['arch.play'] }));
    expect(panel().querySelector('[data-step="grid"]')!.getAttribute('aria-pressed')).toBe('true');
    expect(flowPanel().querySelector('[data-step][aria-pressed="true"]')).toBeNull();
  });
});

describe('the accuracy panel', () => {
  const panel = () => document.querySelector<HTMLElement>('[data-panel="accuracy"]')!;
  it('sets the model beside the simple forecasts, and says where it does worse', async () => {
    await mount('/architecture', DATA);
    const groups = [...panel().querySelectorAll('[data-group]')];
    expect(groups.map((g) => [g.getAttribute('data-group'), g.getAttribute('data-verdict')])).toEqual([['price-24h', 'better'], ['price-7d', 'better'], ['score-24h', 'worse']]);
    expect(groups[0]!.textContent).toContain('1.1%');
    expect(groups[2]!.textContent).toContain(ko['arch.accuracy.worse']);
    expect(groups[2]!.textContent).toContain(ko['arch.accuracy.group']);
    expect(groups[0]!.textContent).not.toContain(ko['arch.accuracy.group']);
    expect(within(panel()).getByRole('link', { name: ko['arch.accuracy.more'] }).getAttribute('href')).toBe(`/forecast?region=${HOME_REGION}&type=${TYPE}`);
  });
  it('says how many of the samples come from the backtest, only where there are some', async () => {
    const accuracy = { price: [error({}), error({ horizon: '7d', n: 120, backtestN: 90 })], score: [] };
    await mount('/architecture', { ...DATA, [FORECAST_PATH]: { ...DATA[FORECAST_PATH] as object, forecast: summary({ accuracy }) } });
    const [day, week] = [...panel().querySelectorAll('[data-group]')];
    expect(day!.textContent).not.toContain('백테스트');
    expect(week!.textContent).toContain('표본 120개. 이 중 90개는 과거 시점으로 돌아가 계산한 백테스트');
  });
  it('says that there is nothing to compare yet when the site answers without a forecast', async () => {
    await mount('/architecture', { ...DATA, [FORECAST_PATH]: { ...DATA[FORECAST_PATH] as object, forecast: null } });
    expect(panel().textContent).toContain(ko['arch.accuracy.none']);
    expect(panel().querySelector('[data-group]')).toBeNull();
    expect(within(panel()).queryByRole('button', { name: ko['error.retry'] })).toBeNull();
  });
  it('says that it is loading while the answer is on its way', async () => {
    await mount('/architecture', { ...DATA, [FORECAST_PATH]: () => new Promise(() => undefined) });
    expect(panel().textContent).toContain(ko['status.loading']);
    expect(panel().textContent).not.toContain(ko['arch.accuracy.none']);
  });
  it('says that the errors could not be loaded, and asks again from its button', async () => {
    const answers: Record<string, unknown> = { ...DATA, [FORECAST_PATH]: () => new Response('{}', { status: 503 }) };
    await mount('/architecture', answers);
    expect(panel().textContent).toContain(ko['error.loadFailed']);
    expect(panel().textContent).not.toContain(ko['arch.accuracy.none']);
    answers[FORECAST_PATH] = DATA[FORECAST_PATH];
    fireEvent.click(within(panel()).getByRole('button', { name: ko['error.retry'] }));
    await waitFor(() => expect(panel().querySelectorAll('[data-group]')).toHaveLength(3));
    expect(panel().textContent).not.toContain(ko['error.loadFailed']);
  });
});

describe('the choices panel', () => {
  it('gives each choice its reason and what it costs', async () => {
    await mount();
    const items = [...document.querySelectorAll('[data-panel="choices"] [data-choice]')];
    expect(items).toHaveLength(6);
    for (const item of items) {
      expect(item.querySelector('h3')?.textContent).toBeTruthy();
      expect([...item.querySelectorAll('dt')].map((el) => el.textContent)).toEqual([ko['arch.choices.why'], ko['arch.choices.cost']]);
    }
  });
});

describe('the messages of the screen', () => {
  const keys = (Object.keys(ko) as MessageKey[]).filter((key) => key.startsWith('arch.'));
  it('say nothing about the account, the addresses or how requests are checked', () => {
    expect(keys.length).toBeGreaterThan(80);
    for (const key of keys) {
      for (const text of [ko[key], en[key]]) expect(text, key).not.toMatch(/\b\d{12}\b|cloudfront\.net|amazonaws|icn-eks|arn:|x-origin|x-visitor|x-spot-monitor|namespace|네임스페이스/i);
    }
  });
  it('claim no more than the system does', () => {
    // each of these stood on the screen once and was not true
    const untrue = [
      /바뀐 시점만|바뀐 값만|바뀔 때만|다를 때만/, // a price is stored whenever AWS publishes one, also the same again
      /DB 조회 없음|데이터베이스를 조회하지 않습니다/, // the status, the visitors and the charts read DynamoDB
      /지난 예측/, // samples of the backtest are no forecasts of the past
      /설명만 씁니다|언어 모델이 숫자를/, // the explanation also names an AZ and a confidence
      /^(?!.*CloudFront는).*데이터는 캐시하지 않습니다/, // the browser keeps some of it
      /그 타입의 화면으로 연결/, // the links stand under the answer
      /only when (it|they) changes?|changes only/i,
      /no database|reads no data/i,
      /earlier forecasts/i,
      /explanation only|makes no numbers/i,
      /is never cached/i,
      /named in it links/i,
    ];
    for (const key of keys) for (const text of [ko[key], en[key]]) for (const claim of untrue) expect(text, key).not.toMatch(claim);
  });
  it('name what a reader would otherwise miss', () => {
    const says = (key: MessageKey, korean: RegExp, english: RegExp) => {
      expect(ko[key], key).toMatch(korean);
      expect(en[key], key).toMatch(english);
    };
    says('arch.view.page.text', /CloudFront는 .*캐시하지 않습니다/, /CloudFront never caches/);
    says('arch.view.history.text', /수집 상태와 접속자 수도/, /status .*visitors/);
    says('arch.forecast.explain.text', /권고 AZ, 신뢰도/, /AZ it recommends .*confidence/);
    // one forecast a day is compared, not each of the 24
    says('arch.forecast.check.text', /그날\(UTC\)의 첫 예측/, /first forecast of each day \(UTC\)/);
    says('arch.collect.snapshot.text', /모델 정보는 따로/, /Model details are stored apart/);
    says('arch.chat.stream.text', /답변 아래/, /[Uu]nder the answer/);
  });
  it('explain every flow, every step and every component', () => {
    const has = (key: string) => expect(Object.hasOwn(ko, key), key).toBe(true);
    for (const flow of FLOW_IDS) {
      has(`arch.flow.${flow}`);
      has(`arch.flow.${flow}.text`);
      for (const step of FLOWS[flow]) for (const part of ['title', 'value', 'text']) has(`arch.${flow}.${step.id}.${part}`);
    }
    for (const node of Object.keys(NODES)) {
      has(`arch.node.${node}`);
      has(`arch.node.${node}.role`);
    }
  });
  it('leave no placeholder open', async () => {
    const { archParams } = await import('./facts.js');
    const { translate } = await import('@spot-monitor/shared');
    // these get their values from what the screen has read
    const own = new Set<string>(['arch.model.example', 'arch.accuracy.lead', 'arch.accuracy.price', 'arch.accuracy.score', 'arch.accuracy.n', 'arch.accuracy.backtest']);
    for (const lang of ['ko', 'en'] as const) {
      for (const key of keys) if (!own.has(key)) expect(translate(lang, key, archParams(lang)), key).not.toMatch(/\{\w+\}/);
    }
  });
});
