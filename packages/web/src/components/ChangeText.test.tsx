import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resetBrowser } from '../testing/dom.js';

async function load() {
  vi.resetModules();
  resetBrowser();
  return import('./ChangeText.js');
}
afterEach(cleanup);

describe('changeLabel', () => {
  it('writes a change with its sign and two decimals, a point change with one', async () => {
    const { changeLabel } = await load();
    expect(changeLabel(1.234, 'pct')).toBe('+1.23%');
    expect(changeLabel(-0.45, 'pct')).toBe('\u22120.45%');
    expect(changeLabel(0, 'pct')).toBe('0.00%');
    expect(changeLabel(12, 'pct')).toBe('+12.00%');
    expect(changeLabel(2.5, 'point')).toBe('+2.5%p');
    expect(changeLabel(-0.3, 'point')).toBe('\u22120.3%p');
    expect(changeLabel(0, 'point')).toBe('0.0%p');
  });
  it('writes a dash for a missing change, which no number looks like', async () => {
    const { changeLabel } = await load();
    expect(changeLabel(null, 'pct')).toBe('-');
    expect(changeLabel(undefined, 'point')).toBe('-');
    expect(changeLabel(Number.NaN, 'pct')).toBe('-');
  });
});

describe('ChangeText', () => {
  it('marks a rise, a fall and no change with a direction as well as a color', async () => {
    const { ChangeText } = await load();
    const dirOf = (value: number | null) => {
      const { container } = render(<ChangeText value={value} />);
      const el = container.querySelector('[data-dir]');
      const out = [el?.getAttribute('data-dir'), el?.textContent, el?.querySelector('svg') != null];
      cleanup();
      return out;
    };
    expect(dirOf(1.234)).toEqual(['up', '+1.23%', true]);
    expect(dirOf(-0.45)).toEqual(['down', '\u22120.45%', true]);
    expect(dirOf(0)).toEqual(['flat', '0.00%', false]);
    expect(dirOf(null)).toEqual(['none', '-', false]);
  });
  it('keeps the triangle out of what is read aloud: the sign says the same', async () => {
    const { ChangeText } = await load();
    const { container } = render(<ChangeText value={3} />);
    expect(container.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
  });
  it('says why a change is missing', async () => {
    const { ChangeText } = await load();
    const { container, rerender } = render(<ChangeText value={null} />);
    expect(container.querySelector('[data-dir]')?.getAttribute('title')).toBe('비교할 이전 가격이 없습니다');
    rerender(<ChangeText value={null} reason="제공 안 함" />);
    expect(container.querySelector('[data-dir]')?.getAttribute('title')).toBe('제공 안 함');
    rerender(<ChangeText value={1} />);
    expect(container.querySelector('[data-dir]')?.hasAttribute('title')).toBe(false);
  });
  it('writes a point change for an index', async () => {
    const { ChangeText } = await load();
    const { container } = render(<ChangeText value={-1.26} unit="point" />);
    expect(container.textContent).toBe('\u22121.3%p');
  });
});
