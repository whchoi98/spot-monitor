import { REGIONS, type JobStatus } from '@spot-monitor/shared';

export type Health = 'ok' | 'late' | 'failed' | 'never';

/** A scheduled job is late once this many of its intervals have passed without a success. */
const LATE_AFTER_INTERVALS = 3;

/**
 * How a collection job is doing at `now` (epoch seconds). A failure counts until a success follows it.
 * A job with interval 0 runs only on request, so no time without a run makes it late.
 */
export function jobHealth(j: JobStatus, now: number): Health {
  if (j.okAt == null) return j.errAt == null ? 'never' : 'failed';
  if (j.errAt != null && j.errAt > j.okAt) return 'failed';
  if (j.expectedIntervalSec > 0 && now - j.okAt > LATE_AFTER_INTERVALS * j.expectedIntervalSec) return 'late';
  return 'ok';
}

export function healthCounts(jobs: readonly JobStatus[], now: number): Record<Health, number> {
  const counts: Record<Health, number> = { ok: 0, late: 0, failed: 0, never: 0 };
  for (const j of jobs) counts[jobHealth(j, now)] += 1;
  return counts;
}

/** The jobs of plan 1 from the most frequent schedule to the one that runs on request. */
const JOB_ORDER = ['prices', 'scores', 'advisor', 'catalog', 'backfill'];
/** The region value of a job that is not split by region. */
export const ALL_REGIONS = 'all';

export interface JobGroup {
  job: string;
  /** seconds between two runs; 0 for a job that runs only on request */
  intervalSec: number;
  rows: JobStatus[];
}

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function jobRank(name: string): number {
  const at = JOB_ORDER.indexOf(name);
  return at < 0 ? JOB_ORDER.length : at;
}

function regionRank(region: string): number {
  if (region === ALL_REGIONS) return -1;
  const at = REGIONS.findIndex((r) => r.code === region);
  return at < 0 ? REGIONS.length : at;
}

/**
 * The jobs of a status answer as one group per job: known jobs in a fixed order, then the rest by
 * name; inside a group the every-region row first, then the regions in the order of the app.
 */
export function groupJobs(jobs: readonly JobStatus[]): JobGroup[] {
  const groups = new Map<string, JobGroup>();
  for (const j of jobs) {
    let group = groups.get(j.job);
    if (!group) {
      group = { job: j.job, intervalSec: j.expectedIntervalSec, rows: [] };
      groups.set(j.job, group);
    }
    group.rows.push(j);
  }
  for (const group of groups.values()) {
    group.rows.sort((a, b) => regionRank(a.region) - regionRank(b.region) || byText(a.region, b.region));
  }
  return [...groups.values()].sort((a, b) => jobRank(a.job) - jobRank(b.job) || byText(a.job, b.job));
}
