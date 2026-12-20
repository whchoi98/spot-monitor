import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resetBrowser } from '../../../testing/dom.js';
import { spec, summaryOf } from '../../../testing/status.js';
import type { TypeQuote } from '../market.js';

const quote = (type: string, change: number | null, minSpot = 0.1234): TypeQuote => ({ spec: spec(type, 2, 8), summary: summaryOf({ minSpot }), change });

const MIXED = [
  quote('m7g.large', 6, 0.0312),
  quote('m7g.xlarge', 5),
  quote('m7g.2xlarge', 4),
  quote('m7g.4xlarge', 3),
  quote('m7g.8xlarge', 2),
  quote('m7g.12xlarge', 1),
  quote('c6g.large', -2),
  quote('c6g.xlarge', -7.5, 12.5),
  quote('c6g.2xlarge', 0),
  quote('c6g.4xlarge', null),
];

interface Setup {
  url?: string;
  pending?: string;
  lang?: 'en';
}

async function mount(list: TypeQuote[] | null, { url = '/', pending, lang }: Setup = {}) {
  vi.resetModules();
  resetBrowser(url);
  if (lang) localStorage.setItem('sm.lang', lang);
  const { Movers } = await import('./Movers.js');
  const view = render(<Movers quotes={list} period="1d" pending={pending} />);
  const panel = view.container.querySelector<HTMLElement>('[data-panel="movers"]')!;
  const types = () => [...panel.querySelectorAll<HTMLElement>('li[data-type]')].map((li) => li.dataset['type']);
  const choose = (dir: 'up' | 'down') => fireEvent.click(panel.querySelector(`input[name="movers"][value="${dir}"]`)!);
  return { ...view, panel, types, choose };
}

afterEach(cleanup);

describe('Movers', () => {
  it('lists the five largest rises first, each with its price and its change', async () => {
    const { panel, types } = await mount(MIXED);
    expect(panel.querySelector('h2')?.textContent).toBe('변동 상위');
    expect((panel.querySelector('input[name="movers"][value="up"]') as HTMLInputElement).checked).toBe(true);
    expect(types()).toEqual(['m7g.large', 'm7g.xlarge', 'm7g.2xlarge', 'm7g.4xlarge', 'm7g.8xlarge']);
    const first = panel.querySelector('li[data-type="m7g.large"]')!;
    expect(first.textContent).toContain('0.0312');
    expect(first.textContent).toContain('+6.00%');
    expect(first.querySelector('[data-dir]')?.getAttribute('data-dir')).toBe('up');
  });

  it('lists the largest falls when the other tab is chosen', async () => {
    const { panel, types, choose } = await mount(MIXED);
    choose('down');
    expect(types()).toEqual(['c6g.xlarge', 'c6g.large']);
    expect(panel.querySelector('li[data-type="c6g.xlarge"]')?.textContent).toContain('\u22127.50%');
    expect(panel.querySelector('li[data-type="c6g.xlarge"]')?.textContent).toContain('12.50');
    choose('up');
    expect(types()[0]).toBe('m7g.large');
  });

  it('opens a type from its link and keeps the rest of the address', async () => {
    const { panel } = await mount(MIXED, { url: '/?region=pdx&chg=7d' });
    const link = panel.querySelector<HTMLAnchorElement>('li[data-type="m7g.xlarge"] a')!;
    expect(link.getAttribute('href')).toBe('/?region=pdx&chg=7d&open=m7g.xlarge');
    const push = vi.spyOn(history, 'pushState');
    fireEvent.click(link);
    expect(location.search).toBe('?region=pdx&chg=7d&open=m7g.xlarge');
    expect(push).toHaveBeenCalledTimes(1);
    push.mockRestore();
  });

  it('says so when no type rose or none fell', async () => {
    const { panel, types, choose } = await mount([quote('m7g.large', 0), quote('m7g.xlarge', null)]);
    expect(types()).toEqual([]);
    expect(panel.textContent).toContain('오른 타입이 없습니다');
    choose('down');
    expect(panel.textContent).toContain('내린 타입이 없습니다');
  });

  it('gives the reason, not "none rose", when no type has a change', async () => {
    const { panel } = await mount([quote('m7g.large', null)]);
    expect(panel.textContent).toContain('비교할 이전 가격이 없습니다');
    expect(panel.textContent).not.toContain('오른 타입이 없습니다');
  });

  it('says what it is waiting for before the snapshot has arrived, and when the region has no type of the kind', async () => {
    const waiting = await mount(null, { pending: '불러오는 중' });
    expect(waiting.panel.textContent).toContain('불러오는 중');
    cleanup();
    const empty = await mount([]);
    expect(empty.panel.textContent).toContain('이 리전에 해당 종류의 타입이 없습니다');
  });

  it('speaks English', async () => {
    const { container, panel, choose } = await mount([quote('m7g.large', 0)], { lang: 'en' });
    expect(panel.querySelector('h2')?.textContent).toBe('Top movers');
    expect(container.querySelector('[role="radiogroup"]')?.getAttribute('aria-label')).toBe('Direction');
    expect(panel.textContent).toContain('No type went up');
    choose('down');
    expect(panel.textContent).toContain('No type went down');
  });
});
