import { dayKey } from '@spot-monitor/shared';
import type { InstanceCatalog } from '@spot-monitor/shared';
import { INSTANCE_CATALOG_KEY, PK_COLLECT, PK_SCORE_CONFIG, SK_ROLLOUT, readJsonGz, scoreSeriesPk, scoresLayerKey, writeJsonGz } from '@spot-monitor/store';
import type { Deps } from '../deps.js';
import type { ScoresLayer } from '../layers.js';
import { errorText } from '../runJob.js';
import type { JobResult } from '../runJob.js';
import { DEFAULT_SCORE_OPTS, INITIAL_ROLLOUT, allGpuSettled, buildScoreConfigs, classifyScoreError, nextRollout, planScoreRun, scoreConfigKey } from '../scoreConfigs.js';
import type { Rollout, ScoreConfig, ScoreConfigState, ScoreOpts } from '../scoreConfigs.js';
import { writeSnapshots } from '../snapshot.js';
import { mapLimit } from '../util.js';

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const WRITE_CONCURRENCY = 16;

const pendingState = (c: ScoreConfig): ScoreConfigState => ({
  kind: c.kind, types: c.types, state: 'pending', reason: null, firstOkAt: null, lastOkAt: null, lastErrAt: null, lastErr: null, lastErrKind: null,
});

/**
 * Collects placement scores. Regions run at once; inside a region the requests are spaced out.
 * A score is appended to its series when it changed or on the first run of a UTC day; the layer
 * file always gets the collection time. Returns the number of AZ scores collected. A run that is
 * not due yet says so and collects nothing. When no request of a region succeeded, the run
 * writes what it has and then fails with the regions and the first error, so that the collect
 * status shows it.
 */
export async function runScores(deps: Deps, opts: ScoreOpts = DEFAULT_SCORE_OPTS): Promise<JobResult> {
  const catalog = await readJsonGz<InstanceCatalog>(deps.objects, INSTANCE_CATALOG_KEY);
  if (!catalog) throw new Error('scores: catalog missing');
  const configs = buildScoreConfigs(catalog);
  const stored = await deps.table.queryItems<ScoreConfigState>(PK_SCORE_CONFIG);
  const before = new Map(stored.map(({ sk, ...state }) => [sk, JSON.stringify(state)]));
  const states = new Map<string, ScoreConfigState>(stored.map(({ sk, ...state }) => [sk, state]));
  const rollout = (await deps.table.getItem<Rollout>(PK_COLLECT, SK_ROLLOUT)) ?? { ...INITIAL_ROLLOUT, intervalSec: opts.baseIntervalSec };
  const now = deps.now();

  const plan = planScoreRun(configs, states, rollout, now, opts);
  if (!plan.run) {
    deps.log({ job: 'scores', skipped: 'interval', intervalSec: rollout.intervalSec, lastRunAt: rollout.lastRunAt });
    return { count: 0, skipped: true };
  }

  for (const c of configs) {
    const key = scoreConfigKey(c);
    const s = states.get(key);
    // keep the stored state but follow the catalog when the sizes of a family change
    states.set(key, s ? { ...s, kind: c.kind, types: c.types } : pendingState(c));
  }
  for (const { key, reason } of plan.skip) {
    const s = states.get(key);
    if (s) states.set(key, { ...s, state: 'skipped', reason });
  }

  const isNew = new Set(plan.activate);
  const today = dayKey(now);
  let stopNew = false;
  let limitOnNew = false;
  let limitOnUsed = false;
  let okCount = 0;
  let activated = 0;
  let count = 0;
  const failedRegions: Array<{ region: string; failed: number; err: string }> = [];

  await Promise.all(
    deps.regions.map(async (region) => {
      const mine = plan.request.filter((c) => c.region === region);
      if (mine.length === 0) return;
      const layer = (await readJsonGz<ScoresLayer>(deps.objects, scoresLayerKey(region))) ?? { region, updatedAt: 0, latest: {} };
      let regionOk = 0;
      let regionFailed = 0;
      let firstErr = '';
      for (const c of mine) {
        const key = scoreConfigKey(c);
        const fresh = isNew.has(key);
        if (fresh && stopNew) continue;
        const state = states.get(key) as ScoreConfigState;
        try {
          const scores = await deps.ec2.placementScores(region, c.types);
          const latest = (layer.latest[c.id] ??= {});
          for (const { azId, score } of scores) {
            const prev = latest[azId];
            if (!prev || prev[1] !== score || dayKey(prev[0]) !== today) {
              await deps.table.appendPoints(scoreSeriesPk(region, c.id, azId), today, [[now, score]]);
            }
            latest[azId] = [now, score];
            count++;
          }
          states.set(key, { ...state, state: 'active', reason: null, firstOkAt: state.firstOkAt ?? now, lastOkAt: now });
          okCount++;
          regionOk++;
          if (fresh) activated++;
        } catch (err) {
          const kind = classifyScoreError(err);
          states.set(key, { ...state, lastErrAt: now, lastErr: errorText(err), lastErrKind: kind });
          if (kind === 'limit') {
            if (state.firstOkAt == null) {
              // The limit counts new configurations: stop adding them in every region for this run.
              limitOnNew = true;
              stopNew = true;
            } else {
              limitOnUsed = true;
            }
          }
          regionFailed++;
          firstErr ||= errorText(err);
          deps.log({ job: 'scores', region, config: c.id, ok: false, kind, err: errorText(err) });
        }
        if (opts.spacingMs > 0) await sleep(opts.spacingMs);
      }
      if (regionOk > 0) {
        layer.updatedAt = now;
        await writeJsonGz(deps.objects, scoresLayerKey(region), layer);
      }
      if (regionOk === 0 && regionFailed > 0) failedRegions.push({ region, failed: regionFailed, err: firstErr });
      deps.log({ job: 'scores', region, requested: mine.length, ok: regionOk });
    }),
  );

  const changed = [...states.entries()].filter(([key, state]) => before.get(key) !== JSON.stringify(state));
  await mapLimit(changed, WRITE_CONCURRENCY, ([key, state]) => deps.table.putItem(PK_SCORE_CONFIG, key, state));

  const next = nextRollout(rollout, { now, limitOnNew, limitOnUsed, okCount, activated, allGpuActive: allGpuSettled(configs, states) }, opts);
  await deps.table.putItem(PK_COLLECT, SK_ROLLOUT, next);
  deps.log({ job: 'scores', okCount, activated, limitOnNew, limitOnUsed, intervalSec: next.intervalSec, newCount: next.newCount });
  await writeSnapshots(deps);
  if (failedRegions.length > 0) {
    failedRegions.sort((a, b) => deps.regions.indexOf(a.region) - deps.regions.indexOf(b.region));
    const where = failedRegions.map((f) => `${f.region} (${f.failed} failed)`).join(', ');
    throw new Error(`scores: no request succeeded in ${where}: ${failedRegions[0]?.err ?? ''}`);
  }
  return { count };
}
