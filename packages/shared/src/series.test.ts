import { describe, expect, it } from 'vitest';
import { dayKey, reduceSeries } from './series.js';
import type { SeriesPoint } from './types.js';

const pts = (n: number): SeriesPoint[] => Array.from({ length: n }, (_, i) => [1_700_000_000 + i * 600, i / 100]);

describe('dayKey', () => {
  it('uses the UTC date', () => {
    expect(dayKey(1797724799)).toBe('2026-12-19');
    expect(dayKey(1797724800)).toBe('2026-12-20');
  });
});

describe('reduceSeries', () => {
  it('keeps at most maxPoints and always the last point', () => {
    const reduced = reduceSeries(pts(5000), 2000);
    expect(reduced.length).toBeLessThanOrEqual(2000);
    expect(reduced.at(-1)).toEqual(pts(5000).at(-1));
  });
  it('stays in ascending time order', () => {
    const reduced = reduceSeries(pts(5000), 100);
    expect(reduced.every((p, i) => i === 0 || p[0] > reduced[i - 1]![0])).toBe(true);
  });
  it('returns short and empty series unchanged', () => {
    expect(reduceSeries(pts(10), 2000)).toEqual(pts(10));
    expect(reduceSeries([], 2000)).toEqual([]);
  });
});
