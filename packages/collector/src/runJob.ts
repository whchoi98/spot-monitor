import type { CollectStatus } from '@spot-monitor/shared';
import { PK_COLLECT, collectSk } from '@spot-monitor/store';
import type { Deps } from './deps.js';

export type JobName = 'catalog' | 'prices' | 'backfill' | 'advisor' | 'scores' | 'models' | 'forecast';

export interface JobResult {
  count: number;
  /** the run found that it was not due and collected nothing: its status stays as it was */
  skipped?: boolean;
}

export type { CollectStatus };

const MAX_ERR_LENGTH = 300;

export function errorText(err: unknown): string {
  const e = err as { name?: string; message?: string };
  return `${e?.name ?? 'Error'}: ${e?.message ?? String(err)}`.slice(0, MAX_ERR_LENGTH);
}

async function runOne(deps: Deps, job: JobName, region: string, fn: () => Promise<JobResult>): Promise<boolean> {
  const sk = collectSk(job, region);
  let outcome: { ok: true; count: number } | { ok: false; err: string };
  try {
    const result = await fn();
    if (result.skipped) {
      deps.log({ job, region, ok: true, skipped: true });
      return true;
    }
    outcome = { ok: true, count: result.count };
  } catch (err) {
    outcome = { ok: false, err: errorText(err) };
  }
  try {
    const prev = await deps.table.getItem<CollectStatus>(PK_COLLECT, sk);
    const now = deps.now();
    const next: CollectStatus = outcome.ok
      ? { okAt: now, count: outcome.count, errAt: prev?.errAt ?? null, err: prev?.err ?? null }
      : { okAt: prev?.okAt ?? null, count: prev?.count ?? null, errAt: now, err: outcome.err };
    await deps.table.putItem(PK_COLLECT, sk, next);
  } catch (err) {
    deps.log({ job, region, ok: false, err: `status write failed: ${errorText(err)}` });
    return false;
  }
  deps.log(outcome.ok ? { job, region, ok: true, count: outcome.count } : { job, region, ok: false, err: outcome.err });
  return outcome.ok;
}

/**
 * Runs fn for every region at once and records the collect status of each. A region that fails
 * does not stop the others; it keeps its previous success time and gets the error recorded.
 */
export async function runPerRegion(deps: Deps, job: JobName, fn: (region: string) => Promise<JobResult>): Promise<{ failed: string[] }> {
  const results = await Promise.all(deps.regions.map((region) => runOne(deps, job, region, () => fn(region))));
  return { failed: deps.regions.filter((_, i) => !results[i]) };
}

/** Runs a job that is not split by region; its status is recorded under region 'all'. */
export async function runOnce(deps: Deps, job: JobName, fn: () => Promise<JobResult>): Promise<{ failed: string[] }> {
  return { failed: (await runOne(deps, job, 'all', fn)) ? [] : ['all'] };
}
