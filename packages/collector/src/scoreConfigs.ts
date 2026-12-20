import { SCORE_BASE_INTERVAL_SEC, dayKey, isGpuType, sizeRank } from '@spot-monitor/shared';
import type { InstanceCatalog, Rollout, ScoreConfigState, ScoreErrorKind, ScoreSkipReason } from '@spot-monitor/shared';

/** One placement score request: the instance types named for one region. */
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
  /** quiet time required after a limit error, and after the GPU configurations are complete */
  gateSec: number;
  baseIntervalSec: number;
  maxIntervalSec: number;
  spacingMs: number;
}

export const DEFAULT_SCORE_OPTS: ScoreOpts = {
  newPerRun: 40,
  newPerDay: 200,
  gateSec: 86400,
  baseIntervalSec: SCORE_BASE_INTERVAL_SEC,
  maxIntervalSec: 21600,
  spacingMs: 300,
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
  return {
    newPerRun: num('SCORE_NEW_PER_RUN', d.newPerRun),
    newPerDay: num('SCORE_NEW_PER_DAY', d.newPerDay),
    gateSec: num('SCORE_GATE_SEC', d.gateSec),
    baseIntervalSec: num('SCORE_BASE_INTERVAL_SEC', d.baseIntervalSec),
    maxIntervalSec: num('SCORE_MAX_INTERVAL_SEC', d.maxIntervalSec),
    spacingMs: num('SCORE_SPACING_MS', d.spacingMs),
  };
}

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

/**
 * Decides what one run requests. Used configurations are always requested; new ones are added a
 * few per run and per UTC day, GPU types first, general families only after every GPU
 * configuration is settled and 24 hours passed without a limit error.
 */
export function planScoreRun(
  configs: ScoreConfig[],
  states: Map<string, ScoreConfigState>,
  rollout: Rollout,
  now: number,
  opts: ScoreOpts,
): { run: boolean; request: ScoreConfig[]; activate: string[]; skip: Array<{ key: string; reason: ScoreSkipReason }> } {
  // The schedule fires every base interval, but a Pod starts some seconds late, so compare
  // the 30-minute slots of the two runs and not their exact start times.
  const due =
    rollout.lastRunAt == null || slotOf(now, opts.baseIntervalSec) - slotOf(rollout.lastRunAt, opts.baseIntervalSec) >= rollout.intervalSec;
  if (!due) return { run: false, request: [], activate: [], skip: [] };

  const skip: Array<{ key: string; reason: ScoreSkipReason }> = [];
  const skipped = new Set<string>();
  const addSkip = (key: string, reason: ScoreSkipReason) => {
    skipped.add(key);
    const s = states.get(key);
    if (s?.state !== 'skipped' || s.reason !== reason) skip.push({ key, reason });
  };

  for (const c of configs) {
    const key = scoreConfigKey(c);
    if (c.kind === 'family' && c.types.length < 3) addSkip(key, 'fewer-than-3-sizes');
    else if (states.get(key)?.state === 'skipped') skipped.add(key);
  }

  let active = configs.filter((c) => !skipped.has(scoreConfigKey(c)) && states.get(scoreConfigKey(c))?.state === 'active');
  if (rollout.maxActive != null && active.length > rollout.maxActive) {
    for (const c of active.slice(rollout.maxActive)) addSkip(scoreConfigKey(c), 'limit');
    active = active.slice(0, rollout.maxActive);
  }

  const today = dayKey(now);
  const usedToday = rollout.newDay === today ? rollout.newCount : 0;
  const quietAfterLimit = rollout.lastLimitErrAt == null || now - rollout.lastLimitErrAt >= opts.gateSec;
  const budget = rollout.maxActive != null || !quietAfterLimit ? 0 : Math.max(0, Math.min(opts.newPerRun, opts.newPerDay - usedToday));

  const activate: string[] = [];
  if (budget > 0) {
    const familiesOpen =
      allGpuSettled(configs, states) && rollout.gpuAllActiveAt != null && now - rollout.gpuAllActiveAt >= opts.gateSec;
    const waiting = configs.filter((c) => {
      const key = scoreConfigKey(c);
      if (skipped.has(key) || states.get(key)?.state === 'active') return false;
      return c.kind === 'type' || familiesOpen;
    });
    // GPU types stay ahead of general families. Within each, a configuration that failed for a
    // reason that can pass is retried after the untried ones; one whose request the service
    // refused comes after everything else. The sort keeps the priority order inside a rank.
    const rank = (c: ScoreConfig): number => {
      const kind = states.get(scoreConfigKey(c))?.lastErrKind;
      if (kind === 'invalid') return 4;
      return (c.kind === 'type' ? 0 : 2) + (kind === 'other' ? 1 : 0);
    };
    for (const c of [...waiting].sort((a, b) => rank(a) - rank(b)).slice(0, budget)) activate.push(scoreConfigKey(c));
  }

  const wanted = new Set([...active.map(scoreConfigKey), ...activate]);
  return { run: true, request: configs.filter((c) => wanted.has(scoreConfigKey(c))), activate, skip };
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
  outcome: { now: number; limitOnNew: boolean; limitOnUsed: boolean; okCount: number; activated: number; allGpuActive: boolean },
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
