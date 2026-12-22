import { REGIONS, type JobStatus, type StatusResponse } from '@spot-monitor/shared';
import { describe, expect, it } from 'vitest';
import { liveTimes } from './live.js';

const NOW = 1_797_675_600;
const job = (name: string, region: string, okAt: number | null, count: number | null = 1): JobStatus => ({ job: name, region, okAt, count, errAt: null, err: null, expectedIntervalSec: 600 });
const status = (jobs: JobStatus[]): StatusResponse => ({
  now: NOW, jobs, scores: { active: 0, pending: 0, skipped: 0, total: 0, intervalSec: 1800, lastLimitErrAt: null, gpuAllActiveAt: null },
});
const prices = REGIONS.map((r, i) => job('prices', r.code, NOW - 100 * (i + 1)));

describe('liveTimes', () => {
  it('gives the oldest of the price collections, and the time and size of the last forecast run', () => {
    expect(liveTimes(status([...prices, job('forecast', 'all', NOW - 1800, 18_127)]))).toEqual({ prices: NOW - 100 * REGIONS.length, forecast: NOW - 1800, series: 18_127 });
  });
  it('gives no time for the prices while a region has none', () => {
    expect(liveTimes(status(prices.slice(1))).prices).toBeNull();
    expect(liveTimes(status([...prices.slice(1), job('prices', REGIONS[0]!.code, null)])).prices).toBeNull();
  });
  it('gives nothing for a forecast job that never succeeded, and nothing without a status', () => {
    expect(liveTimes(status([job('forecast', 'all', null, null)]))).toEqual({ prices: null, forecast: null, series: null });
    expect(liveTimes(status([]))).toEqual({ prices: null, forecast: null, series: null });
    expect(liveTimes(null)).toEqual({ prices: null, forecast: null, series: null });
  });
});
