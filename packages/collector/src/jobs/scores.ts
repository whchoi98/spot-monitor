import { HOME_REGION, REGION_SCORE_KEY, dayKey, servableTypes } from '@spot-monitor/shared';
import type { InstanceCatalog, ModelCatalog } from '@spot-monitor/shared';
import { INSTANCE_CATALOG_KEY, MODEL_CATALOG_KEY, PK_COLLECT, PK_SCORE_CONFIG, SK_ROLLOUT, readJsonGz, scoreSeriesPk, scoresLayerKey, writeJsonGz } from '@spot-monitor/store';
import type { Deps } from '../deps.js';
import type { ScoresLayer } from '../layers.js';
import { errorText } from '../runJob.js';
import type { JobResult } from '../runJob.js';
import { DEFAULT_SCORE_OPTS, INITIAL_ROLLOUT, allGpuSettled, buildScoreConfigs, classifyScoreError, nextRollout, planScoreRun, scoreConfigKey } from '../scoreConfigs.js';
import type { Rollout, ScoreBundle, ScoreConfig, ScoreConfigState, ScoreOpts } from '../scoreConfigs.js';
import { writeSnapshots } from '../snapshot.js';
import { mapLimit } from '../util.js';

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const WRITE_CONCURRENCY = 16;

const pendingState = (c: ScoreConfig): ScoreConfigState => ({
  kind: c.kind, types: c.types, state: 'pending', reason: null, firstOkAt: null, lastOkAt: null, lastErrAt: null, lastErr: null, lastErrKind: null, req: null,
});

/** The regions of a request with the state key of the configuration each one stands for. */
const membersOf = (b: ScoreBundle): Array<{ region: string; key: string }> =>
  b.regions.flatMap((region, i) => {
    const key = b.keys[i];
    return key === undefined ? [] : [{ region, key }];
  });

/**
 * The GPU types that can serve a model of the model catalog: new requests for them go out first.
 * Without that catalog, or with one that cannot be read, the set is empty and the order is by GPU
 * memory alone; the run does not fail for it.
 */
async function servableFrom(deps: Deps, catalog: InstanceCatalog): Promise<Set<string>> {
  try {
    const models = await readJsonGz<ModelCatalog>(deps.objects, MODEL_CATALOG_KEY);
    return models ? servableTypes(catalog, models) : new Set();
  } catch (err) {
    deps.log({ job: 'scores', models: 'unreadable', err: errorText(err) });
    return new Set();
  }
}

/**
 * Collects placement scores. One request names every region that offers a type or family and
 * answers with one score per region; the requests of a run go out one after another, spaced out.
 * A used request goes back to the regional endpoint that answered it. New requests go to the open
 * endpoints in turn, because each endpoint has its own limit on new ones; when one refuses for
 * the limit, the request tries the next, and the endpoint takes no new request for a day.
 * A score is appended to its series when it changed or on the first run of a UTC day; the layer
 * file always gets the collection time. Returns the number of region scores collected. A run that
 * is not due yet says so and collects nothing. When no request that names a region succeeded, or
 * a score could not be written to its series, the run writes what it has and then fails with the
 * first error, so that the collect status shows it.
 */
export async function runScores(deps: Deps, opts: ScoreOpts = DEFAULT_SCORE_OPTS): Promise<JobResult> {
  const catalog = await readJsonGz<InstanceCatalog>(deps.objects, INSTANCE_CATALOG_KEY);
  if (!catalog) throw new Error('scores: catalog missing');
  const configs = buildScoreConfigs(catalog, await servableFrom(deps, catalog));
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
  for (const key of plan.stale) {
    const s = states.get(key);
    if (s) states.set(key, { ...s, state: 'pending', reason: null });
  }

  const today = dayKey(now);
  const regions = [...new Set(plan.bundles.flatMap((b) => b.regions))];
  const layers = new Map<string, ScoresLayer>();
  await Promise.all(
    regions.map(async (region) => {
      layers.set(region, (await readJsonGz<ScoresLayer>(deps.objects, scoresLayerKey(region))) ?? { region, updatedAt: 0, latest: {} });
    }),
  );
  /** per region: requests that named it and succeeded or failed, and the first error */
  const tally = new Map(regions.map((region) => [region, { ok: 0, failed: 0, err: '' }]));
  /** the endpoints that still take new requests in this run, and the ones that refused for the limit */
  const open = [...plan.open];
  const limited = new Set<string>();
  let turn = 0;
  let limitOnNew = false;
  let limitOnUsed = false;
  let okCount = 0;
  let activated = 0;
  let count = 0;
  /** scores the service gave that could not be written to their series */
  const unwritten: string[] = [];

  for (const b of plan.bundles) {
    // The limit counts new requests: once every endpoint has refused, no other new request goes out in this run.
    if (b.fresh && open.length === 0) continue;
    const members = membersOf(b);
    // Only the request is inside this try: what fails here is the answer of the service, and
    // its kind decides how the rollout goes on. Writing the scores is handled apart, below.
    let answer: Map<string, number> | null = null;
    let via = HOME_REGION;
    for (;;) {
      via = (b.fresh ? open[turn++ % open.length] : b.via) ?? HOME_REGION;
      try {
        answer = new Map((await deps.ec2.regionScores(b.regions, b.types, via)).map((s) => [s.region, s.score]));
        break;
      } catch (err) {
        const kind = classifyScoreError(err);
        const text = errorText(err);
        deps.log({ job: 'scores', config: b.id, via, regions: b.regions, ok: false, kind, err: text });
        if (kind === 'limit') {
          limited.add(via);
          const at = open.indexOf(via);
          if (at >= 0) open.splice(at, 1);
          if (b.fresh) {
            limitOnNew = true;
            // the endpoint is full and the request is not at fault: the next open endpoint is asked
            if (open.length > 0) continue;
          } else {
            limitOnUsed = true;
          }
        }
        for (const { region, key } of members) {
          const state = states.get(key);
          if (state) states.set(key, { ...state, lastErrAt: now, lastErr: text, lastErrKind: kind });
          const counts = tally.get(region);
          if (counts) {
            counts.failed++;
            counts.err ||= text;
          }
        }
        break;
      }
    }
    if (answer) {
      // The service answered, so the request is used for every member, whatever happens to the writes.
      okCount++;
      if (b.fresh) activated++;
      for (const { region, key } of members) {
        const layer = layers.get(region);
        const state = states.get(key);
        const counts = tally.get(region);
        if (!layer || !state || !counts) continue;
        states.set(key, { ...state, state: 'active', reason: null, firstOkAt: state.firstOkAt ?? now, lastOkAt: now, req: b.req, via });
        counts.ok++;
        const score = answer.get(region);
        if (score === undefined) {
          // the service left the region out of its answer: it has no score now
          layer.latest[b.id] = {};
          continue;
        }
        const prev = layer.latest[b.id]?.[REGION_SCORE_KEY];
        if (!prev || prev[1] !== score || dayKey(prev[0]) !== today) {
          try {
            await deps.table.appendPoints(scoreSeriesPk(region, b.id, REGION_SCORE_KEY), today, [[now, score]]);
          } catch (err) {
            // The layer keeps the value it had, so the next run sees a change and writes this point.
            const text = errorText(err);
            unwritten.push(`${region} ${b.id}: ${text}`);
            deps.log({ job: 'scores', config: b.id, region, ok: false, kind: 'storage', err: text });
            continue;
          }
        }
        layer.latest[b.id] = { [REGION_SCORE_KEY]: [now, score] };
        count++;
      }
    }
    if (opts.spacingMs > 0) await sleep(opts.spacingMs);
  }

  await Promise.all(
    [...layers].map(async ([region, layer]) => {
      if ((tally.get(region)?.ok ?? 0) === 0) return;
      // Only region scores stay: this drops the AZ scores of the first scheme and an entry left empty above.
      layer.latest = Object.fromEntries(
        Object.entries(layer.latest).flatMap(([id, entry]) => {
          const point = entry[REGION_SCORE_KEY];
          return point ? [[id, { [REGION_SCORE_KEY]: point }]] : [];
        }),
      );
      layer.updatedAt = now;
      await writeJsonGz(deps.objects, scoresLayerKey(region), layer);
    }),
  );

  const changed = [...states.entries()].filter(([key, state]) => before.get(key) !== JSON.stringify(state));
  await mapLimit(changed, WRITE_CONCURRENCY, ([key, state]) => deps.table.putItem(PK_SCORE_CONFIG, key, state));

  const next = nextRollout(rollout, { now, limitOnNew, limitOnUsed, okCount, activated, allGpuActive: allGpuSettled(configs, states), limited: [...limited] }, opts);
  await deps.table.putItem(PK_COLLECT, SK_ROLLOUT, next);
  deps.log({ job: 'scores', requests: plan.bundles.length, okCount, activated, limitOnNew, limitOnUsed, limited: [...limited], intervalSec: next.intervalSec, newCount: next.newCount });
  await writeSnapshots(deps);
  const failedRegions = regions
    .flatMap((region) => {
      const counts = tally.get(region);
      return counts && counts.ok === 0 && counts.failed > 0 ? [{ region, ...counts }] : [];
    })
    .sort((a, b) => deps.regions.indexOf(a.region) - deps.regions.indexOf(b.region));
  if (failedRegions.length > 0) {
    const where = failedRegions.map((f) => `${f.region} (${f.failed} failed)`).join(', ');
    throw new Error(`scores: no request succeeded in ${where}: ${failedRegions[0]?.err ?? ''}`);
  }
  if (unwritten.length > 0) {
    throw new Error(`scores: ${unwritten.length} score series write${unwritten.length === 1 ? '' : 's'} failed, first ${unwritten[0] ?? ''}`);
  }
  return { count };
}
