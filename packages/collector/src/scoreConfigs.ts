import { HOME_REGION, REGIONS, SCORE_BASE_INTERVAL_SEC, dayKey, isGpuType, isOldGeneration, parseType, sizeRank } from '@spot-monitor/shared';
import type { InstanceCatalog, Rollout, ScoreConfigState, ScoreErrorKind, ScoreSkipReason } from '@spot-monitor/shared';

/**
 * The instance types whose placement score stands for one type or family in one region. The
 * configurations of several regions that share an id and a type list are asked for in one
 * request (ScoreBundle).
 */
export interface ScoreConfig {
  region: string;
  /** 't:<type>' for a GPU type, 'f:<family>' for a general family */
  id: string;
  kind: 'type' | 'family';
  types: string[];
  gpuMemMiB: number;
}

export type { Rollout, ScoreConfigState, ScoreErrorKind };

export interface ScoreOpts {
  newPerRun: number;
  newPerDay: number;
  /** quiet time required after a limit error before new requests are added again */
  gateSec: number;
  baseIntervalSec: number;
  maxIntervalSec: number;
  spacingMs: number;
  /**
   * The regional endpoints that requests are sent to. Every request names all the regions of its
   * type or family whichever endpoint it goes to; the service counts new requests per endpoint
   * (10 in 24 hours, measured), so each endpoint adds its own allowance.
   */
  endpoints: string[];
}

export const DEFAULT_SCORE_OPTS: ScoreOpts = {
  newPerRun: 40,
  newPerDay: 200,
  gateSec: 86400,
  baseIntervalSec: SCORE_BASE_INTERVAL_SEC,
  maxIntervalSec: 21600,
  spacingMs: 300,
  endpoints: REGIONS.map((r) => r.code),
};

export const INITIAL_ROLLOUT: Rollout = {
  intervalSec: DEFAULT_SCORE_OPTS.baseIntervalSec,
  lastRunAt: null,
  lastLimitErrAt: null,
  newDay: null,
  newCount: 0,
  gpuAllActiveAt: null,
  maxActive: null,
};

export function scoreOptsFromEnv(env: NodeJS.ProcessEnv): ScoreOpts {
  const num = (name: string, fallback: number): number => {
    const v = Number(env[name]);
    return env[name] !== undefined && Number.isFinite(v) && v >= 0 ? v : fallback;
  };
  const d = DEFAULT_SCORE_OPTS;
  const named = [...new Set((env['SCORE_ENDPOINTS'] ?? '').split(',').map((name) => name.trim()))].filter((name) => REGION_NAME.test(name));
  return {
    newPerRun: num('SCORE_NEW_PER_RUN', d.newPerRun),
    newPerDay: num('SCORE_NEW_PER_DAY', d.newPerDay),
    gateSec: num('SCORE_GATE_SEC', d.gateSec),
    baseIntervalSec: num('SCORE_BASE_INTERVAL_SEC', d.baseIntervalSec),
    maxIntervalSec: num('SCORE_MAX_INTERVAL_SEC', d.maxIntervalSec),
    spacingMs: num('SCORE_SPACING_MS', d.spacingMs),
    endpoints: named.length > 0 ? named : d.endpoints,
  };
}

const REGION_NAME = /^[a-z]{2}(-[a-z]+)+-\d+$/;

/** When each endpoint last refused a request for the limit. An item from before endpoints were spread holds the time of the home endpoint. */
const limitTimes = (rollout: Rollout): Record<string, number> =>
  rollout.limitAt ?? (rollout.lastLimitErrAt == null ? {} : { [HOME_REGION]: rollout.lastLimitErrAt });

export const scoreConfigKey = (c: Pick<ScoreConfig, 'region' | 'id'>): string => `${c.region}#${c.id}`;

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The fixed list of request configurations, in priority order: GPU types first (types that can
 * serve a catalog model, then smaller total GPU memory, then name), then general families by
 * name. Regions alternate within one type or family.
 */
export function buildScoreConfigs(catalog: InstanceCatalog, servable: Set<string> = new Set()): ScoreConfig[] {
  const gpu: ScoreConfig[] = [];
  const family: ScoreConfig[] = [];
  for (const region of Object.keys(catalog.regions).sort()) {
    const sizes = new Map<string, string[]>();
    for (const type of Object.keys(catalog.regions[region]?.offerings ?? {})) {
      const spec = catalog.specs[type];
      if (!spec) continue;
      if (isGpuType(spec)) {
        gpu.push({ region, id: `t:${type}`, kind: 'type', types: [type], gpuMemMiB: spec.gpu?.memMiBTotal ?? 0 });
      } else {
        const list = sizes.get(spec.family);
        if (list) list.push(spec.size);
        else sizes.set(spec.family, [spec.size]);
      }
    }
    for (const [name, list] of sizes) {
      const smallest = [...list].sort((a, b) => sizeRank(a) - sizeRank(b) || byText(a, b)).slice(0, 3);
      family.push({ region, id: `f:${name}`, kind: 'family', types: smallest.map((size) => `${name}.${size}`), gpuMemMiB: 0 });
    }
  }
  const servableRank = (c: ScoreConfig) => (servable.has(c.types[0] ?? '') ? 0 : 1);
  gpu.sort((a, b) => servableRank(a) - servableRank(b) || a.gpuMemMiB - b.gpuMemMiB || byText(a.id, b.id) || byText(a.region, b.region));
  family.sort((a, b) => byText(a.id, b.id) || byText(a.region, b.region));
  return [...gpu, ...family];
}

/** A GPU configuration is settled when it is collected, skipped, or was rejected for a reason other than the limit. */
const isSettled = (s: ScoreConfigState | undefined): boolean =>
  s !== undefined && (s.state === 'active' || s.state === 'skipped' || s.lastErrKind === 'other' || s.lastErrKind === 'invalid');

export function allGpuSettled(configs: ScoreConfig[], states: Map<string, ScoreConfigState>): boolean {
  return configs.every((c) => c.kind !== 'type' || isSettled(states.get(scoreConfigKey(c))));
}

const slotOf = (t: number, base: number): number => Math.floor(t / base) * base;

/** The name of one request: its instance types and every region it asks about. The limit of each endpoint counts these. */
export const requestId = (types: string[], regions: string[]): string => `${types.join(',')}@${[...regions].sort().join(',')}`;

/** The configurations of every region that share an id and a type list: one request to the service. */
export interface ScoreBundle {
  id: string;
  kind: 'type' | 'family';
  types: string[];
  /** sorted */
  regions: string[];
  req: string;
  /** state keys of the member configurations, in the order of `regions` */
  keys: string[];
  /** no endpoint has answered this request yet, so it counts against the limit on new ones where it is sent */
  fresh: boolean;
  /** the endpoint that answered a used request; a new one gets its endpoint during the run */
  via: string | null;
}

export interface ScorePlan {
  run: boolean;
  /** the member configurations of `bundles`, in priority order */
  request: ScoreConfig[];
  /** state keys of the members of the fresh bundles */
  activate: string[];
  skip: Array<{ key: string; reason: ScoreSkipReason }>;
  /** what to ask the service, in priority order */
  bundles: ScoreBundle[];
  /** the endpoints that take new requests in this run: no limit error in the last 24 hours */
  open: string[];
  /**
   * State keys that wait again, whether or not this run asks for them: collected configurations
   * whose request changed (a region joined or left), because the score they hold answered another
   * request, and skipped ones whose own reason no longer holds.
   */
  stale: string[];
}

/** A reason that follows from the configuration itself, so it is worked out again on every run. */
function ownSkipReason(c: ScoreConfig): ScoreSkipReason | null {
  const name = c.id.slice(2);
  if (isOldGeneration(c.kind === 'type' ? parseType(name).family : name, c.kind === 'type')) return 'old-generation';
  return c.kind === 'family' && c.types.length < 3 ? 'fewer-than-3-sizes' : null;
}

/**
 * Groups configurations by id and type list, in the order they first appear. A bundle is used
 * when every member was collected with the very request the bundle makes now, at one endpoint; a
 * region that joins or leaves changes the request, and the service counts it as a new one.
 */
function bundlesOf(configs: ScoreConfig[], states: Map<string, ScoreConfigState>): ScoreBundle[] {
  const groups = new Map<string, ScoreConfig[]>();
  for (const c of configs) {
    const name = `${c.id}|${c.types.join(',')}`;
    const members = groups.get(name);
    if (members) members.push(c);
    else groups.set(name, [c]);
  }
  return [...groups.values()].flatMap((group) => {
    const members = [...group].sort((a, b) => byText(a.region, b.region));
    const first = members[0];
    if (!first) return [];
    const regions = members.map((c) => c.region);
    const keys = members.map(scoreConfigKey);
    const req = requestId(first.types, regions);
    const vias = new Set(keys.map((key) => states.get(key)?.via ?? HOME_REGION));
    const used =
      vias.size === 1 &&
      keys.every((key) => {
        const s = states.get(key);
        return s?.state === 'active' && s.req === req;
      });
    return [{ id: first.id, kind: first.kind, types: first.types, regions, req, keys, fresh: !used, via: used ? ([...vias][0] ?? HOME_REGION) : null }];
  });
}

/**
 * Decides what one run requests. One request covers every region of a type or family, and the
 * numbers that pace the rollout (new per run and per UTC day, maxActive) count requests. Used
 * requests are always sent; new ones are added a few at a time, GPU types before general
 * families, while an endpoint is open: one that refused a request for the limit takes no new
 * request for 24 hours and one interval. Old generations and families with fewer than three
 * sizes are left out.
 */
export function planScoreRun(
  configs: ScoreConfig[],
  states: Map<string, ScoreConfigState>,
  rollout: Rollout,
  now: number,
  opts: ScoreOpts,
): ScorePlan {
  // The schedule fires every base interval, but a Pod starts some seconds late, so compare
  // the 30-minute slots of the two runs and not their exact start times.
  const due =
    rollout.lastRunAt == null || slotOf(now, opts.baseIntervalSec) - slotOf(rollout.lastRunAt, opts.baseIntervalSec) >= rollout.intervalSec;
  if (!due) return { run: false, request: [], activate: [], skip: [], bundles: [], open: [], stale: [] };

  const skip: Array<{ key: string; reason: ScoreSkipReason }> = [];
  const skipped = new Set<string>();
  /** skipped in the stored state for a reason of their own that no longer holds */
  const unskipped: string[] = [];
  const addSkip = (key: string, reason: ScoreSkipReason) => {
    skipped.add(key);
    const s = states.get(key);
    if (s?.state !== 'skipped' || s.reason !== reason) skip.push({ key, reason });
  };

  for (const c of configs) {
    const key = scoreConfigKey(c);
    const reason = ownSkipReason(c);
    if (reason) addSkip(key, reason);
    else {
      // Only a skip for the limit is a stored decision. A stored reason that no longer holds
      // (the family gained a size, the generation rule changed) puts the configuration back in line.
      const s = states.get(key);
      if (s?.state === 'skipped') {
        if (s.reason === 'limit') skipped.add(key);
        else unskipped.push(key);
      }
    }
  }

  const all = bundlesOf(configs.filter((c) => !skipped.has(scoreConfigKey(c))), states);
  let used = all.filter((b) => !b.fresh);
  if (rollout.maxActive != null && used.length > rollout.maxActive) {
    for (const b of used.slice(rollout.maxActive)) for (const key of b.keys) addSkip(key, 'limit');
    used = used.slice(0, rollout.maxActive);
  }

  const today = dayKey(now);
  const usedToday = rollout.newDay === today ? rollout.newCount : 0;
  // An endpoint takes new requests again in the first slot that begins a whole interval after the
  // 24 hours. The requests it took in the run of the limit error were first used some seconds
  // after that run began, and one new request sent a moment too early is refused and keeps the
  // endpoint closed for another day.
  const refusedAt = limitTimes(rollout);
  const open = opts.endpoints.filter((endpoint) => {
    const at = refusedAt[endpoint];
    return at === undefined || slotOf(now, opts.baseIntervalSec) - slotOf(at, opts.baseIntervalSec) >= opts.gateSec + opts.baseIntervalSec;
  });
  const budget = rollout.maxActive != null || open.length === 0 ? 0 : Math.max(0, Math.min(opts.newPerRun, opts.newPerDay - usedToday));

  // GPU types stay ahead of general families. Within each, a request that failed for a reason
  // that can pass is retried after the untried ones; one the service refused comes after
  // everything else. The sort keeps the priority order inside a rank.
  const rank = (b: ScoreBundle): number => {
    const kinds = b.keys.map((key) => states.get(key)?.lastErrKind);
    if (kinds.includes('invalid')) return 4;
    return (b.kind === 'type' ? 0 : 2) + (kinds.includes('other') ? 1 : 0);
  };
  const fresh = budget > 0 ? all.filter((b) => b.fresh).sort((a, b) => rank(a) - rank(b)).slice(0, budget) : [];

  const chosen = new Set([...used, ...fresh]);
  const bundles = all.filter((b) => chosen.has(b));
  const wanted = new Set(bundles.flatMap((b) => b.keys));
  return {
    run: true,
    request: configs.filter((c) => wanted.has(scoreConfigKey(c))),
    activate: fresh.flatMap((b) => b.keys),
    skip,
    bundles,
    open,
    stale: [...all.filter((b) => b.fresh).flatMap((b) => b.keys.filter((key) => states.get(key)?.state === 'active')), ...unskipped],
  };
}

interface AwsError {
  name?: string;
  message?: string;
  $metadata?: { httpStatusCode?: number };
}

const THROTTLE_NAMES = new Set(['RequestLimitExceeded', 'Throttling', 'ThrottlingException']);
/** client errors about who asks or when, not about what is asked: they pass when the cause is fixed */
const CALLER_ERROR = /auth|unauthorized|accessdenied|expired|token|signature|optin/i;

/**
 * 'throttle': the request rate was too high. 'limit': the account's placement score
 * configuration limit. The documentation does not name the limit error, so any other client
 * error whose name or message mentions a limit counts as one. 'invalid': any other client error
 * about the request itself. 'other': server and network errors and errors about the caller.
 */
export function classifyScoreError(err: unknown): ScoreErrorKind {
  const e = (err ?? {}) as AwsError;
  if (e.name && THROTTLE_NAMES.has(e.name)) return 'throttle';
  const status = e.$metadata?.httpStatusCode ?? 0;
  if (status < 400 || status >= 500) return 'other';
  if (/limit|exceed/i.test(`${e.name ?? ''} ${e.message ?? ''}`)) return 'limit';
  if (status === 401 || status === 403 || CALLER_ERROR.test(e.name ?? '')) return 'other';
  return 'invalid';
}

export function nextRollout(
  rollout: Rollout,
  /** `limited`: the endpoints that refused a request for the limit in this run */
  outcome: { now: number; limitOnNew: boolean; limitOnUsed: boolean; okCount: number; activated: number; allGpuActive: boolean; limited: string[] },
  opts: ScoreOpts,
): Rollout {
  const { now } = outcome;
  const today = dayKey(now);
  const next: Rollout = {
    ...rollout,
    lastRunAt: now,
    newDay: today,
    newCount: (rollout.newDay === today ? rollout.newCount : 0) + outcome.activated,
    gpuAllActiveAt: rollout.gpuAllActiveAt ?? (outcome.allGpuActive ? now : null),
    limitAt: { ...limitTimes(rollout), ...Object.fromEntries(outcome.limited.map((endpoint) => [endpoint, now])) },
  };
  if (outcome.limitOnNew || outcome.limitOnUsed) next.lastLimitErrAt = now;
  if (outcome.limitOnUsed) {
    if (rollout.intervalSec >= opts.maxIntervalSec) next.maxActive = outcome.okCount;
    else next.intervalSec = Math.min(opts.maxIntervalSec, rollout.intervalSec * 2);
  } else if (!outcome.limitOnNew && rollout.intervalSec > opts.baseIntervalSec) {
    const quiet = rollout.lastLimitErrAt == null || now - rollout.lastLimitErrAt >= opts.gateSec;
    if (quiet) next.intervalSec = Math.max(opts.baseIntervalSec, Math.floor(rollout.intervalSec / 2));
  }
  return next;
}
