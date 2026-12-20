import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resetBrowser } from '../testing/dom.js';

async function load() {
  vi.resetModules();
  resetBrowser();
  return (await import('./RangeGauge.js')).RangeGauge;
}
afterEach(cleanup);
const usd = (n: number) => n.toFixed(2);

describe('RangeGauge', () => {
  it('shows the ends of a range and where the value stands between them', async () => {
    const RangeGauge = await load();
    const { container } = render(<RangeGauge label="7일 범위" low={1} high={3} value={2} format={usd} />);
    expect(container.querySelector('[data-end="low"]')?.textContent).toBe('1.00');
    expect(container.querySelector('[data-end="high"]')?.textContent).toBe('3.00');
    expect(container.querySelector('[data-pos]')?.getAttribute('data-pos')).toBe('50');
    expect(container.textContent).toContain('7일 범위');
  });
  it('keeps a value outside the range at the nearer end', async () => {
    const RangeGauge = await load();
    const { container, rerender } = render(<RangeGauge label="r" low={1} high={3} value={0.5} format={usd} />);
    expect(container.querySelector('[data-pos]')?.getAttribute('data-pos')).toBe('0');
    rerender(<RangeGauge label="r" low={1} high={3} value={9} format={usd} />);
    expect(container.querySelector('[data-pos]')?.getAttribute('data-pos')).toBe('100');
  });
  it('shows a dash and the reason instead of a position when there is no range', async () => {
    const RangeGauge = await load();
    const cases: Array<[number | null, number | null, number | null]> = [[null, null, 2], [1, 3, null], [2, 2, 2], [Number.NaN, 3, 2]];
    for (const [low, high, value] of cases) {
      const { container } = render(<RangeGauge label="90일 범위" low={low} high={high} value={value} format={usd} />);
      expect(container.querySelector('[data-pos]')).toBeNull();
      expect(container.querySelector('[data-empty]')?.textContent).toBe('-');
      expect(container.querySelector('[data-empty]')?.getAttribute('title')).toBe('범위를 계산할 가격 변화가 없습니다');
      cleanup();
    }
  });
});
