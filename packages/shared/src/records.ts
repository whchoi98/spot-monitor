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

/**
 * Where a region's score is kept in place of an AZ id: the key inside one configuration of the
 * scores layer and the last part of the score series partition key.
 */
export const REGION_SCORE_KEY = 'region';

/** The state item of one placement score configuration (pk 'C#score2', sk '<region>#<configId>'). */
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
  /**
   * The request that last answered for this configuration: '<types>@<regions>'. One request names
   * every region that offers the types, and the account's limit counts requests, so the
   * configuration counts as used only while this equals the request it belongs to now.
   */
  req?: string | null;
  /**
   * The regional endpoint that answered `req`. The service counts new requests per endpoint and
   * lets a used one be repeated only where it was used, so the request goes back to this one.
   * Items written while every request went to the home region have no value: the home region.
   */
  via?: string | null;
}

/** How the scores job adds configurations and paces itself (pk 'M#collect', sk 'scores#rollout2'). Counts are in requests. */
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
  /**
   * Per regional endpoint, the start of the run in which it last refused a request for the limit:
   * no new request goes to it for 24 hours and one interval. An item without it was written while every request went to the home region,
   * and `lastLimitErrAt` is the time of that endpoint.
   */
  limitAt?: Record<string, number>;
}
