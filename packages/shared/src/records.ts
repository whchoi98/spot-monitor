// Table items that the collector writes and the API reads.
import type { ScoreSkipReason, ScoreState } from './types.js';

/** The collect status item of one job and region (pk 'M#collect', sk '<job>#<region|all>'). */
export interface CollectStatus {
  okAt: number | null;
  count: number | null;
  errAt: number | null;
  err: string | null;
}

/** Seconds between two runs of the scores schedule before any limit error slows it down. */
export const SCORE_BASE_INTERVAL_SEC = 1800;

/**
 * 'limit': the account's configuration limit. 'throttle': the request rate. 'invalid': the service
 * refused the request itself, so trying again gives the same answer. 'other': anything that can
 * pass (server and network errors, permissions) and is tried again.
 */
export type ScoreErrorKind = 'limit' | 'throttle' | 'invalid' | 'other';

/** The state item of one placement score configuration (pk 'C#score', sk '<region>#<configId>'). */
export interface ScoreConfigState {
  kind: 'type' | 'family';
  types: string[];
  state: ScoreState;
  reason: ScoreSkipReason | null;
  firstOkAt: number | null;
  lastOkAt: number | null;
  lastErrAt: number | null;
  lastErr: string | null;
  lastErrKind: ScoreErrorKind | null;
}

/** How the scores job adds configurations and paces itself (pk 'M#collect', sk 'scores#rollout'). */
export interface Rollout {
  intervalSec: number;
  lastRunAt: number | null;
  lastLimitErrAt: number | null;
  /** UTC day that newCount belongs to */
  newDay: string | null;
  newCount: number;
  gpuAllActiveAt: number | null;
  /** set when the interval is at its maximum and used configurations still hit the limit */
  maxActive: number | null;
}
