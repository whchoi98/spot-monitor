import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resetBrowser } from '../../testing/dom.js';

const LABEL = '최근 7일 최저 0.1000, 최고 0.2000';

async function mount(values: ReadonlyArray<number | null>, theme?: 'light') {
  vi.resetModules();
  resetBrowser('/');
  if (theme) localStorage.setItem('sm.theme', theme);
  const { Spark } = await import('./Spark.js');
  const view = render(<Spark values={values} label={LABEL} />);
  const spark = view.container.querySelector<HTMLElement>('[data-spark]')!;
  const line = () => spark.querySelector('svg path[stroke]');
  return { ...view, spark, line };
}

afterEach(cleanup);

describe('Spark', () => {
  it('draws 29 values, the first of them missing, as one line in a box of 96 by 24', async () => {
    const values = [...Array.from({ length: 5 }, () => null), ...Array.from({ length: 24 }, (_, i) => 0.1 + i * 0.004)];
    const { spark, line } = await mount(values);
    expect(spark.dataset['spark']).toBe('up');
    expect(spark.querySelector('svg')?.getAttribute('viewBox')).toBe('0 0 96 24');
    expect(spark.querySelectorAll('svg path[stroke]').length).toBe(1);
    expect(line()?.getAttribute('d')).not.toMatch(/NaN|undefined/);
    // the line starts where the first value is, not at the left edge
    expect(Number(/^M([\d.]+)/.exec(line()?.getAttribute('d') ?? '')?.[1])).toBeGreaterThan(10);
  });

  it('colors the line by the direction from the first value to the last', async () => {
    const up = await mount([0.1, 0.3, 0.2]);
    expect(up.spark.dataset['spark']).toBe('up');
    expect(up.line()?.getAttribute('stroke')).toContain('#F5495E');
    cleanup();
    const down = await mount([0.2, 0.3, null, 0.1]);
    expect(down.spark.dataset['spark']).toBe('down');
    expect(down.line()?.getAttribute('stroke')).toContain('#4391FF');
    cleanup();
    const flat = await mount([0.2, 0.3, 0.2]);
    expect(flat.spark.dataset['spark']).toBe('flat');
    expect(flat.line()?.getAttribute('stroke')).toContain('#A6AFC0');
    cleanup();
    const light = await mount([0.1, 0.2], 'light');
    expect(light.line()?.getAttribute('stroke')).toContain('#D4212F');
  });

  it('draws a price that never moved as a level line', async () => {
    const { spark, line } = await mount([0.2, 0.2, 0.2, 0.2]);
    expect(spark.dataset['spark']).toBe('flat');
    expect(line()?.getAttribute('d')).not.toMatch(/NaN|undefined/);
  });

  it("shows '-' with the reason in place of a line through fewer than two values", async () => {
    const one = await mount([null, null, 0.1]);
    expect(one.spark.dataset['spark']).toBe('none');
    expect(one.spark.textContent).toBe('-');
    expect(one.spark.getAttribute('title')).toBe('추이를 표현할 가격이 부족합니다');
    expect(one.spark.querySelector('svg')).toBeNull();
    cleanup();
    const none = await mount([]);
    expect(none.spark.textContent).toBe('-');
    cleanup();
    const broken = await mount([Number.NaN, 0.1, Number.POSITIVE_INFINITY]);
    expect(broken.spark.textContent).toBe('-');
  });

  it('keeps the drawing out of the tab order and out of what is read aloud, and reads the label in its place', async () => {
    const { spark } = await mount([0.1, 0.2]);
    const drawing = spark.querySelector('svg')!.closest('[inert]');
    expect(drawing).not.toBeNull();
    expect(spark.contains(drawing)).toBe(true);
    const read = [...spark.children].filter((child) => child !== drawing).map((child) => child.textContent);
    expect(read).toEqual([LABEL]);
  });
});
