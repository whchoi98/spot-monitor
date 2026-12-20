import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GpuSpec } from '@spot-monitor/shared';
import { resetBrowser } from '../../../testing/dom.js';
import { L40S, spec, summaryOf } from '../../../testing/status.js';
import type { TypeQuote } from '../market.js';

const quote = (type: string, change: number | null, gpu: GpuSpec | null = null): TypeQuote => ({ spec: spec(type, 2, 8, gpu), summary: summaryOf(), change });
const model = (name: string): GpuSpec => ({ ...L40S, name });

interface Setup {
  mode?: 'general' | 'gpu';
  pending?: string;
  lang?: 'en';
}

async function mount(list: TypeQuote[] | null, { mode = 'general', pending, lang }: Setup = {}) {
  vi.resetModules();
  resetBrowser('/');
  if (lang) localStorage.setItem('sm.lang', lang);
  const { GroupBars } = await import('./GroupBars.js');
  const view = render(<GroupBars quotes={list} mode={mode} period="1d" pending={pending} />);
  const panel = view.container.querySelector<HTMLElement>('[data-panel="groups"]')!;
  const items = () => [...panel.querySelectorAll<HTMLElement>('li[data-group]')];
  const item = (key: string) => panel.querySelector<HTMLElement>(`li[data-group="${key}"]`)!;
  return { ...view, panel, items, item };
}

afterEach(cleanup);

describe('GroupBars', () => {
  it('lists the average change of each instance class, the largest rise first', async () => {
    const { panel, items, item } = await mount([
      quote('c6g.large', 4),
      quote('c6g.xlarge', 2),
      quote('m7g.large', -1.5),
      quote('r7g.large', 0),
      quote('i4i.large', null),
    ]);
    expect(panel.querySelector('h2')?.textContent).toBe('분류별 변동');
    expect(items().map((li) => li.dataset['group'])).toEqual(['compute', 'memory', 'general']);
    expect(item('compute').textContent).toContain('컴퓨팅 최적화');
    expect(item('compute').textContent).toContain('+3.00%');
    expect(item('memory').textContent).toContain('메모리 최적화');
    expect(item('memory').textContent).toContain('0.00%');
    expect(item('general').textContent).toContain('범용');
    expect(item('general').textContent).toContain('\u22121.50%');
    expect(item('compute').getAttribute('title')).toBe('변동을 계산한 타입 2개');
  });

  it('draws each bar against the largest average, on the side of its direction', async () => {
    const { item } = await mount([quote('c6g.large', 4), quote('c6g.xlarge', 2), quote('m7g.large', -1.5), quote('r7g.large', 0)]);
    expect(item('compute').dataset['dir']).toBe('up');
    expect(item('compute').querySelector<HTMLElement>('[data-bar]')?.style.width).toBe('100%');
    expect(item('general').dataset['dir']).toBe('down');
    expect(item('general').querySelector<HTMLElement>('[data-bar]')?.style.width).toBe('50%');
    // an average of nothing has no bar; its figure says 0.00%
    expect(item('memory').dataset['dir']).toBe('flat');
    expect(item('memory').querySelector('[data-bar]')).toBeNull();
  });

  it('groups the GPU types by GPU model', async () => {
    const { panel, items, item } = await mount([quote('g6e.xlarge', 2, model('L40S')), quote('g6e.2xlarge', 0, model('L40S')), quote('g4dn.xlarge', -4, model('T4'))], {
      mode: 'gpu',
    });
    expect(panel.querySelector('h2')?.textContent).toBe('GPU 모델별 변동');
    expect(items().map((li) => li.dataset['group'])).toEqual(['L40S', 'T4']);
    expect(item('L40S').textContent).toContain('L40S');
    expect(item('L40S').querySelector<HTMLElement>('[data-bar]')?.style.width).toBe('25%');
    expect(item('T4').querySelector<HTMLElement>('[data-bar]')?.style.width).toBe('100%');
  });

  it('names the instance types that carry each GPU model: the family when it has several, the type when it is one', async () => {
    const { item } = await mount(
      [quote('g6e.xlarge', 2, model('L40S')), quote('g6e.2xlarge', 0, model('L40S')), quote('g6e.4xlarge', null, model('L40S')), quote('g4dn.xlarge', -4, model('T4'))],
      { mode: 'gpu' },
    );
    expect(item('L40S').querySelector('[data-group-types]')?.textContent).toBe('g6e');
    expect(item('T4').querySelector('[data-group-types]')?.textContent).toBe('g4dn.xlarge');
    // the whole list on hover and for a screen reader; the count is of the types with a change
    expect(item('L40S').getAttribute('title')).toBe('L40S 탑재 타입: g6e.xlarge, g6e.2xlarge, g6e.4xlarge (변동을 계산한 타입 2개)');
    expect(item('L40S').textContent).toContain('L40S 탑재 타입: g6e.xlarge, g6e.2xlarge, g6e.4xlarge');
    expect(item('L40S').querySelector('[data-group-types]')?.getAttribute('aria-hidden')).toBe('true');
  });

  it('names no types beside an instance class', async () => {
    const { item } = await mount([quote('c6g.large', 4), quote('c6g.xlarge', 2)]);
    expect(item('compute').querySelector('[data-group-types]')).toBeNull();
    expect(item('compute').getAttribute('title')).toBe('변동을 계산한 타입 2개');
  });

  it('keeps both ends of a list longer than its eight lines and says, where it cut, how many it left out', async () => {
    const many = Array.from({ length: 10 }, (_, i) => quote(`g${i}.xlarge`, 10 - i, model(`M${i}`)));
    const { panel } = await mount(many, { mode: 'gpu' });
    expect([...panel.querySelectorAll<HTMLElement>('ol > li')].map((li) => li.dataset['group'] ?? li.textContent)).toEqual(['M0', 'M1', 'M2', 'M3', '이 밖에 3개', 'M7', 'M8', 'M9']);
    // the bars are still measured against the largest average of them all
    expect(panel.querySelector<HTMLElement>('li[data-group="M9"] [data-bar]')?.style.width).toBe('10%');
    cleanup();
    const few = await mount(many.slice(0, 8), { mode: 'gpu' });
    expect(few.items().length).toBe(8);
    expect(few.panel.querySelector('[data-more]')).toBeNull();
  });

  it('names a family it does not know "기타"', async () => {
    const { item } = await mount([quote('zz9.large', 1)]);
    expect(item('other').textContent).toContain('기타');
  });

  it('gives the reason in words when no type has a change, and says what it is waiting for before the snapshot', async () => {
    const none = await mount([quote('m7g.large', null)]);
    expect(none.panel.textContent).toContain('비교할 이전 가격이 없습니다');
    expect(none.items()).toEqual([]);
    cleanup();
    const empty = await mount([]);
    expect(empty.panel.textContent).toContain('이 리전에 해당 종류의 타입이 없습니다');
    cleanup();
    const waiting = await mount(null, { pending: '아직 수집한 데이터가 없습니다' });
    expect(waiting.panel.textContent).toContain('아직 수집한 데이터가 없습니다');
  });

  it('speaks English', async () => {
    const general = await mount([quote('c6g.large', 4), quote('x2gd.large', -1)], { lang: 'en' });
    expect(general.panel.querySelector('h2')?.textContent).toBe('Change by class');
    expect(general.item('compute').textContent).toContain('Compute optimized');
    expect(general.item('memory').textContent).toContain('Memory optimized');
    expect(general.item('compute').getAttribute('title')).toBe('1 types with a change');
    cleanup();
    const gpu = await mount([quote('g6e.xlarge', 2, model('L40S'))], { mode: 'gpu', lang: 'en' });
    expect(gpu.panel.querySelector('h2')?.textContent).toBe('Change by GPU model');
    expect(gpu.item('L40S').getAttribute('title')).toBe('Types with L40S: g6e.xlarge (1 types with a change)');
  });
});
