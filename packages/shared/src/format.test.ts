import { describe, expect, it } from 'vitest';
import { formatGiB, formatGpu, formatUsd } from './format.js';

describe('formatUsd', () => {
  it('keeps more decimals for smaller prices', () => {
    expect(formatUsd(1.226)).toBe('1.226');
    expect(formatUsd(0.0283)).toBe('0.0283');
    expect(formatUsd(37.3777)).toBe('37.38');
    expect(formatUsd(123.456)).toBe('123.5');
  });
  it('shows a dash for a missing or non-finite value', () => {
    expect(formatUsd(null)).toBe('-');
    expect(formatUsd(Number.NaN)).toBe('-');
  });
});

describe('formatGiB', () => {
  it('drops a trailing .0', () => {
    expect(formatGiB(131072)).toBe('128');
    expect(formatGiB(512)).toBe('0.5');
  });
});

describe('formatGpu', () => {
  it('shows name, count and total memory', () => {
    expect(formatGpu({ name: 'L40S', maker: 'NVIDIA', count: 1, memMiBEach: 45776, memMiBTotal: 45776 })).toBe('L40S x1, 44.7 GiB');
    expect(formatGpu(null)).toBe('-');
  });
});
