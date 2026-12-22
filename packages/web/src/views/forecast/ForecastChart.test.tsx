import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { ForecastChart } from './ForecastChart.js';
import type { ForecastRow } from './rows.js';

// The chart is drawn here by the library itself: what it writes for a screen reader and in the
// tooltip is made from the field names of the rows it is given.

const G = 1_797_681_600; // 2026-12-19T12:00:00Z
const HOUR = 3_600_000;
const rows: ForecastRow[] = [
  { t: G * 1000 - 12 * HOUR, value: 0.81, low: null, high: null },
  { t: G * 1000 - 6 * HOUR, value: 0.8, low: null, high: null },
  { t: G * 1000, value: 0.8, low: 0.8, high: 0.8 },
  { t: G * 1000 + 24 * HOUR, value: 0.79, low: 0.7, high: 0.9 },
];
const KO = { value: 'Spot 가격', low: '하한(추정)', high: '상한(추정)' };

afterEach(cleanup);

describe('ForecastChart', () => {
  it('names the value of the table for screen readers in the language of the page, not by a field name', () => {
    const { container } = render(<ForecastChart kind="price" rows={rows} generatedAt={G} label="g6e.4xlarge 가격" columns={KO} />);
    const table = container.querySelector('table');
    expect(table).not.toBeNull();
    const text = table?.textContent ?? '';
    expect(text).toContain('Spot 가격');
    expect(text).not.toMatch(/\bvalue\b|\blow\b|\bhigh\b/);
  });
  it('writes no field name anywhere in what it renders', () => {
    const { container } = render(<ForecastChart kind="score" rows={rows} generatedAt={G} label="g6e.4xlarge placement score" columns={{ value: 'placement score', low: '하한(추정)', high: '상한(추정)' }} />);
    expect(container.textContent ?? '').not.toMatch(/\bvalue\b|\blow\b|\bhigh\b/);
    expect(container.innerHTML).not.toMatch(/>\s*(?:value|low|high)\s*</);
  });
});
