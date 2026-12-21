import { SCORE_BASE_INTERVAL_SEC, scoreConfigIdFor } from '@spot-monitor/shared';
import type { ChatUsage, CollectStatus, InstanceCatalog, JobStatus, Rollout, ScoreConfigState, StatusResponse } from '@spot-monitor/shared';
import { PK_COLLECT, PK_SCORE_CONFIG, SK_ROLLOUT, SK_ROLLOUT_FIRST_SCHEME, scoreConfigSk } from '@spot-monitor/store';
import type { TableStore } from '@spot-monitor/store';

/** Seconds between two runs of each schedule. The scores schedule follows its rollout item; backfill has none. */
const EXPECTED_INTERVAL_SEC: Record<string, number> = { prices: 600, advisor: 21600, catalog: 86400, models: 86400 };

const currentKeys = new WeakMap<InstanceCatalog, Set<string>>();

/** State keys of the configurations the catalog has now. A state item of a type that left the catalog is not in it. */
function currentConfigKeys(catalog: InstanceCatalog): Set<string> {
  let keys = currentKeys.get(catalog);
  if (keys) return keys;
  keys = new Set();
  for (const [region, regionCatalog] of Object.entries(catalog.regions)) {
    for (const type of Object.keys(regionCatalog.offerings)) {
      const spec = catalog.specs[type];
      if (spec) keys.add(scoreConfigSk(region, scoreConfigIdFor(spec)));
    }
  }
  currentKeys.set(catalog, keys);
  return keys;
}

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The collect status of every job and region, and how far the score configurations have been added. */
export async function loadStatus(table: TableStore, catalog: InstanceCatalog | null, now: number): Promise<StatusResponse> {
  const [items, states] = await Promise.all([
    table.queryItems<Partial<CollectStatus> & Partial<Rollout>>(PK_COLLECT),
    table.queryItems<ScoreConfigState>(PK_SCORE_CONFIG),
  ]);
  const rollout = items.find((item) => item.sk === SK_ROLLOUT);
  const intervalSec = rollout?.intervalSec ?? SCORE_BASE_INTERVAL_SEC;

  const jobs: JobStatus[] = [];
  for (const item of items) {
    const sep = item.sk.indexOf('#');
    // the two rollout items are not the status of a job
    if (item.sk === SK_ROLLOUT || item.sk === SK_ROLLOUT_FIRST_SCHEME || sep <= 0) continue;
    const job = item.sk.slice(0, sep);
    jobs.push({
      job,
      region: item.sk.slice(sep + 1),
      okAt: item.okAt ?? null,
      count: item.count ?? null,
      errAt: item.errAt ?? null,
      err: item.err ?? null,
      expectedIntervalSec: job === 'scores' ? intervalSec : (EXPECTED_INTERVAL_SEC[job] ?? 0),
    });
  }
  jobs.sort((a, b) => byText(a.job, b.job) || byText(a.region, b.region));

  const current = catalog ? currentConfigKeys(catalog) : null;
  const counts = { active: 0, pending: 0, skipped: 0 };
  for (const state of states) {
    if (current && !current.has(state.sk)) continue;
    if (state.state in counts) counts[state.state]++;
  }

  return {
    now,
    jobs,
    scores: {
      ...counts,
      total: counts.active + counts.pending + counts.skipped,
      intervalSec,
      lastLimitErrAt: rollout?.lastLimitErrAt ?? null,
      gpuAllActiveAt: rollout?.gpuAllActiveAt ?? null,
    },
  };
}

/**
 * The usage of the chat for the status answer. Null when there is no chat to report or its item
 * cannot be read: the status of the collection is shown all the same.
 */
export async function chatUsageOrNull(read: (() => Promise<ChatUsage>) | undefined): Promise<ChatUsage | null> {
  if (!read) return null;
  try {
    return await read();
  } catch {
    return null;
  }
}
