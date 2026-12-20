import { describe, expect, it } from 'vitest';
import { REGIONS, type JobStatus } from '@spot-monitor/shared';
import { groupJobs, healthCounts, jobHealth } from './health.js';

const NOW = 1_797_675_600;
const A = REGIONS[0]!.code;
const B = REGIONS[1]!.code;

const job = (over: Partial<JobStatus> = {}): JobStatus => ({
  job: 'prices',
  region: A,
  okAt: null,
  count: null,
  errAt: null,
  err: null,
  expectedIntervalSec: 600,
  ...over,
});

describe('jobHealth', () => {
  it('is never for a job without a success and without an error', () => {
    expect(jobHealth(job(), NOW)).toBe('never');
  });
  it('is failed when the last error is later than the last success', () => {
    expect(jobHealth(job({ okAt: NOW - 600, errAt: NOW - 60, err: 'x' }), NOW)).toBe('failed');
  });
  it('is failed for a job that only ever failed', () => {
    expect(jobHealth(job({ errAt: NOW - 60, err: 'x' }), NOW)).toBe('failed');
  });
  it('is ok again once a success follows the error', () => {
    expect(jobHealth(job({ okAt: NOW - 60, errAt: NOW - 600, err: 'x' }), NOW)).toBe('ok');
  });
  it('is late after more than three intervals without a success', () => {
    expect(jobHealth(job({ okAt: NOW - 1800 }), NOW)).toBe('ok');
    expect(jobHealth(job({ okAt: NOW - 1801 }), NOW)).toBe('late');
  });
  it('follows the interval of the job', () => {
    expect(jobHealth(job({ job: 'catalog', okAt: NOW - 3 * 86400, expectedIntervalSec: 86400 }), NOW)).toBe('ok');
    expect(jobHealth(job({ job: 'catalog', okAt: NOW - 3 * 86400 - 1, expectedIntervalSec: 86400 }), NOW)).toBe('late');
  });
  it('is never late for a job that runs only on request', () => {
    expect(jobHealth(job({ job: 'backfill', okAt: NOW - 90 * 86400, expectedIntervalSec: 0 }), NOW)).toBe('ok');
  });
  it('is failed, not late, when both hold', () => {
    expect(jobHealth(job({ okAt: NOW - 7200, errAt: NOW - 60, err: 'x' }), NOW)).toBe('failed');
  });
  it('is ok for a success stamped ahead of this clock', () => {
    expect(jobHealth(job({ okAt: NOW + 30 }), NOW)).toBe('ok');
  });
});

describe('healthCounts', () => {
  it('counts the jobs of each health', () => {
    const jobs = [
      job({ okAt: NOW - 60 }),
      job({ region: B, okAt: NOW - 60 }),
      job({ job: 'scores', region: 'all', okAt: NOW - 7200, expectedIntervalSec: 1800 }),
      job({ job: 'catalog', errAt: NOW - 60, err: 'x', expectedIntervalSec: 86400 }),
      job({ job: 'backfill', expectedIntervalSec: 0 }),
    ];
    expect(healthCounts(jobs, NOW)).toEqual({ ok: 2, late: 1, failed: 1, never: 1 });
  });
  it('is all zero without jobs', () => {
    expect(healthCounts([], NOW)).toEqual({ ok: 0, late: 0, failed: 0, never: 0 });
  });
});

describe('groupJobs', () => {
  const names = (jobs: JobStatus[]) => groupJobs(jobs).map((group) => group.job);

  it('lists the scheduled jobs in a fixed order, whatever order the answer has', () => {
    const jobs = ['backfill', 'catalog', 'advisor', 'scores', 'prices'].map((name) => job({ job: name }));
    expect(names(jobs)).toEqual(['prices', 'scores', 'advisor', 'catalog', 'backfill']);
  });
  it('puts a job it does not know after the known ones, by name', () => {
    const jobs = ['models', 'backfill', 'forecast', 'prices'].map((name) => job({ job: name }));
    expect(names(jobs)).toEqual(['prices', 'backfill', 'forecast', 'models']);
  });
  it('keeps the regions of a job together in the order of the app, with every-region rows first', () => {
    const last = REGIONS.at(-1)!.code;
    const jobs = [job({ region: last }), job({ region: 'zz-unknown-1' }), job({ region: A }), job({ region: 'all' })];
    const [group] = groupJobs(jobs);
    expect(group?.rows.map((row) => row.region)).toEqual(['all', A, last, 'zz-unknown-1']);
  });
  it('carries the interval of the job', () => {
    const [group] = groupJobs([job({ expectedIntervalSec: 600 }), job({ region: B, expectedIntervalSec: 600 })]);
    expect(group?.intervalSec).toBe(600);
  });
  it('is empty without jobs', () => {
    expect(groupJobs([])).toEqual([]);
  });
});
