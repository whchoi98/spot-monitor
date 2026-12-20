import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resetBrowser } from '../../../testing/dom.js';
import { spec, summaryOf } from '../../../testing/status.js';
import type { ChangePeriod, TypeQuote } from '../market.js';

const quotes = (...changes: Array<number | null>): TypeQuote[] =>
  changes.map((change, i) => ({ spec: spec(`m7g.${i + 1}xlarge`, 2, 8), summary: summaryOf(), change }));

interface Setup {
  period?: ChangePeriod;
  pending?: string;
  lang?: 'en';
}

async function mount(list: TypeQuote[] | null, { period = '1d', pending, lang }: Setup = {}) {
  vi.resetModules();
  resetBrowser('/');
  if (lang) localStorage.setItem('sm.lang', lang);
  const { MarketPulse } = await import('./MarketPulse.js');
  const view = render(<MarketPulse quotes={list} period={period} pending={pending} />);
  const panel = view.container.querySelector<HTMLElement>('[data-panel="pulse"]')!;
  const count = (name: string) => panel.querySelector(`[data-count="${name}"]`)?.textContent ?? null;
  const widths = () => [...panel.querySelectorAll<HTMLElement>('[data-seg]')].map((seg) => [seg.dataset['seg'], seg.style.width]);
  return { ...view, panel, count, widths };
}

afterEach(cleanup);

describe('MarketPulse', () => {
  it('counts the types that rose, stayed and fell, and gives the share that rose', async () => {
    const { panel, count } = await mount(quotes(1.2, 0.4, 0, -3));
    expect(panel.querySelector('[data-share]')?.textContent).toBe('50%');
    expect(count('up')).toMatch(/^상승\s*2$/);
    expect(count('flat')).toMatch(/^보합\s*1$/);
    expect(count('down')).toMatch(/^하락\s*1$/);
    expect(count('none')).toBeNull();
  });

  it('draws the three shares as one bar whose parts add up to 100%', async () => {
    const even = await mount(quotes(1, 1, 0, -1));
    expect(even.widths()).toEqual([
      ['up', '50%'],
      ['flat', '25%'],
      ['down', '25%'],
    ]);
    cleanup();
    const thirds = await mount(quotes(1, 0, -1));
    expect(thirds.widths().reduce((sum, [, width]) => sum + parseFloat(width ?? '0'), 0)).toBeCloseTo(100, 6);
    cleanup();
    // a share of nothing is not drawn
    const two = await mount(quotes(1, -1));
    expect(two.widths().map(([name]) => name)).toEqual(['up', 'down']);
  });

  it('leaves the types without a change out of the share and says how many they are', async () => {
    const { panel, count } = await mount(quotes(1, null, null));
    expect(panel.querySelector('[data-share]')?.textContent).toBe('100%');
    expect(count('up')).toMatch(/^상승\s*1$/);
    expect(count('none')).toBe('변동을 계산하지 못한 타입 2개');
  });

  it('gives the reason in words, and no figure, when no type has a change', async () => {
    const { panel } = await mount(quotes(null, null));
    expect(panel.textContent).toContain('비교할 이전 가격이 없습니다');
    expect(panel.querySelector('[data-share]')).toBeNull();
    expect(panel.querySelector('[data-count]')).toBeNull();
    expect(panel.querySelector('[data-seg]')).toBeNull();
    expect(panel.textContent).not.toMatch(/\d+%/);
  });

  it('says so when the region has no type of the kind on screen', async () => {
    const { panel } = await mount([]);
    expect(panel.textContent).toContain('이 리전에 해당 종류의 타입이 없습니다');
    expect(panel.querySelector('[data-share]')).toBeNull();
  });

  it('says what it is waiting for before the snapshot has arrived', async () => {
    const { panel } = await mount(null, { pending: '불러오는 중' });
    expect(panel.textContent).toContain('불러오는 중');
    expect(panel.querySelector('[data-share]')).toBeNull();
  });

  it('is a region named by its title and names the period next to it', async () => {
    const day = await mount(quotes(1));
    expect(day.panel.getAttribute('aria-labelledby')).toBe(day.panel.querySelector('h2')?.id);
    expect(day.panel.querySelector('h2')?.textContent).toBe('시장 요약');
    expect(day.panel.querySelector('header')?.textContent).toContain('24시간');
    expect(day.panel.textContent).toContain('상승 비중');
    cleanup();
    const week = await mount(quotes(1), { period: '7d' });
    expect(week.panel.querySelector('header')?.textContent).toContain('7일');
  });

  it('speaks English', async () => {
    const { panel, count } = await mount(quotes(1, 0, -1, null), { lang: 'en' });
    expect(panel.querySelector('h2')?.textContent).toBe('Market summary');
    expect(panel.textContent).toContain('Share rising');
    expect(count('up')).toMatch(/^Up\s*1$/);
    expect(count('flat')).toMatch(/^Unchanged\s*1$/);
    expect(count('down')).toMatch(/^Down\s*1$/);
    expect(count('none')).toBe('1 types without a change');
  });
});
