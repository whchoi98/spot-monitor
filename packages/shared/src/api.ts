// Response bodies of the HTTP API, shared by the API and the web app.
import type { ForecastSummary } from './forecast.js';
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

/** The use of the chat on one UTC day, over all Pods. */
export interface ChatUsage {
  /** false when the chat is switched off: the screen then does not offer it */
  enabled: boolean;
  /** UTC date, YYYY-MM-DD */
  day: string;
  /** questions admitted that day, never more than `limit` */
  questions: number;
  /** questions the day allows */
  limit: number;
  /** model calls made for those questions */
  calls: number;
}

export interface StatusResponse {
  now: number;
  jobs: JobStatus[];
  scores: ScoreRolloutStatus;
  /** the explanations made today, and when the forecast of each region was made (null without one) */
  forecast?: ForecastUsage & { generatedAt: Record<string, number | null> };
  /** absent from an API without the chat, and when the usage could not be read */
  chat?: ChatUsage;
}

/** GET and POST /api/presence: how many browsers are on the site now and how many have ever been. */
export interface PresenceResponse {
  /** browsers that signalled within the last `windowSec` seconds */
  active: number;
  /** browsers counted since `since`, each once */
  total: number;
  /** when the first visitor was counted, epoch seconds; null before that */
  since: number | null;
  /** when the two numbers were read, epoch seconds */
  asOf: number;
  windowSec: number;
}

/** One line of a chart: an AZ for prices; for scores the region, with its code as `az` and REGION_SCORE_KEY as `azId`. */
export interface SeriesEntry {
  az: string;
  azId: string;
  /** ascending by time; the first point may lie before the window: it is the value in effect at its start */
  points: SeriesPoint[];
}

export type SeriesResponse =
  | { kind: 'price'; region: string; type: string; days: number; series: SeriesEntry[] }
  | { kind: 'score'; region: string; config: string; days: number; series: SeriesEntry[] };

/** How many explanations of forecasts were made on a UTC day, and how many may be. */
export interface ForecastUsage {
  /** YYYY-MM-DD in UTC */
  day: string;
  used: number;
  limit: number;
}

/** GET /api/forecast: the forecast of one type in one region. */
export interface ForecastResponse {
  /** null for a pair without a price and a score forecast */
  forecast: ForecastSummary | null;
  usage: ForecastUsage;
  /**
   * The average placement score by weekday and hour in UTC (cell 0 is Monday 00:00 to 01:00) of
   * the configuration the type belongs to. `cells` is null under 14 days of history; the whole is
   * null without a forecast or a configuration.
   */
  profile: { days: number; cells: Array<number | null> | null } | null;
  /**
   * For how many seconds the server answers a stored explanation as it is. The screen offers a
   * new run only for an explanation older than this: before that a request would make none.
   */
  explainCacheSec: number;
}

/** POST /api/forecast/explain: the forecast with the explanation that was made or was already there. */
export interface ExplainResponse {
  forecast: ForecastSummary | null;
  /** a new explanation was written by this request */
  made: boolean;
  /** why none was written; null when one was, or when the stored one is young enough */
  refused: 'limit-day' | 'limit-visitor' | 'failed' | 'no-forecast' | null;
  /**
   * 'address' when the limit-day refusal is the limit of the browser's network address for the UTC
   * day, and not the limit of the site. It is a field of its own and not a code of `refused`: a
   * screen that was loaded before this limit existed has a sentence for limit-day and none for a
   * new code, and it stays in a browser until the visitor takes the update.
   */
  scope?: 'address';
  usage: ForecastUsage;
  /** how many more this browser may ask for in this hour */
  visitorLeft: number;
}
