// Response bodies of the HTTP API, shared by the API and the web app.
import type { SeriesPoint } from './types.js';

export interface JobStatus {
  job: string;
  region: string;
  okAt: number | null;
  count: number | null;
  errAt: number | null;
  err: string | null;
  /** seconds between two runs of the schedule; 0 for a job that runs only on request */
  expectedIntervalSec: number;
}

export interface ScoreRolloutStatus {
  active: number;
  pending: number;
  skipped: number;
  total: number;
  intervalSec: number;
  lastLimitErrAt: number | null;
  gpuAllActiveAt: number | null;
}

export interface StatusResponse {
  now: number;
  jobs: JobStatus[];
  scores: ScoreRolloutStatus;
}

export interface SeriesEntry {
  az: string;
  azId: string;
  /** ascending by time; the first point may lie before the window: it is the value in effect at its start */
  points: SeriesPoint[];
}

export type SeriesResponse =
  | { kind: 'price'; region: string; type: string; days: number; series: SeriesEntry[] }
  | { kind: 'score'; region: string; config: string; days: number; series: SeriesEntry[] };
