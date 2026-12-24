import { PATH_STEPS, PREDICTION_STEPS, QUANTILES } from '@spot-monitor/shared';
import { EngineError } from './engine.js';
import type { EngineSeries, ForecastEngine } from './engine.js';

// The client of the serving server (serving/chronos). The request and the answer are the two
// files in serving/chronos/contract; the tests of both sides read them.

const READY_STEP_MS = 10_000;
const READY_TIMEOUT_MS = 10_000;
const RETRY_WAITS_MS = [1000, 4000, 16_000];
const DEFAULT_BATCH = 256;
/** How often one request is sent to another server after the one before it went away. */
const NEXT_SERVERS = 2;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The body of POST /predict. `batchSize` is how many series the model reads together. */
export function requestBody(series: EngineSeries[], batchSize: number): object {
  return {
    inputs: series.map((s) => ({ target: s.values, item_id: s.id, start: new Date(s.start * 1000).toISOString() })),
    parameters: { prediction_length: PREDICTION_STEPS, freq: '1h', quantile_levels: [...QUANTILES], batch_size: batchSize },
  };
}

/**
 * The rows of an answer: for each series that was sent and answered in full, [P10, P50, P90] at
 * each of PATH_STEPS. A series with a missing level, an array that is not PREDICTION_STEPS long
 * or a value that is not a finite number is left out, and so is one that was not sent. Throws
 * when the answer does not have the shape of the contract at all.
 */
export function parseResponse(raw: unknown, series: EngineSeries[]): Map<string, number[][]> {
  if (!isRecord(raw) || !Array.isArray(raw['predictions'])) throw new Error('forecast: the answer is not the JSON of the contract');
  const sent = new Set(series.map((s) => s.id));
  const levels = QUANTILES.map(String);
  const rows = new Map<string, number[][]>();
  for (const p of raw['predictions'] as unknown[]) {
    if (!isRecord(p) || typeof p['item_id'] !== 'string' || !sent.has(p['item_id']) || !isRecord(p['quantiles'])) continue;
    const quantiles = p['quantiles'];
    const columns: number[][] = [];
    for (const level of levels) {
      const column = quantiles[level];
      if (!Array.isArray(column) || column.length !== PREDICTION_STEPS || !column.every((v) => typeof v === 'number' && Number.isFinite(v))) break;
      columns.push(column as number[]);
    }
    if (columns.length !== levels.length) continue;
    rows.set(p['item_id'], PATH_STEPS.map((step) => columns.map((column) => column[step - 1] as number)));
  }
  return rows;
}

type Outcome =
  | { kind: 'ok'; rows: Map<string, number[][]> }
  | { kind: 'refused' }
  | { kind: 'retry'; error: EngineError }
  | { kind: 'fatal'; error: EngineError };

/**
 * The forecast engine behind `url`: GET <url>/readyz, POST <url>/predict and POST <url>/finish,
 * nothing else and no redirect. `start` asks every 10 seconds until the server is ready. `predict`
 * sends a request up to four times (after 1, 4 and 16 seconds) when the server is not there, does
 * not answer in `timeoutMs` or fails; a request the server refuses (400, 413) is not sent again
 * but halved, down to the one series that is refused, which then has no rows.
 *
 * The server runs on Spot capacity, which can be reclaimed during a run. When it is still not
 * there after the four tries, `predict` waits for the next one and sends the request again.
 * `readyWaitMs` is how long the engine waits for a server in all, at the start and later together,
 * so a run without one ends before its Job's deadline.
 */
export function makeHttpEngine(o: {
  url: string;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  readyWaitMs?: number;
  timeoutMs?: number;
  batchSize?: number;
}): ForecastEngine {
  const base = o.url.replace(/\/+$/, '');
  const fetchFn = o.fetch ?? fetch;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const now = o.now ?? Date.now;
  const readyWaitMs = o.readyWaitMs ?? 1_200_000;
  const timeoutMs = o.timeoutMs ?? 120_000;
  const batchSize = o.batchSize ?? DEFAULT_BATCH;
  let waitLeftMs = readyWaitMs;
  let finished = false;

  async function ready(): Promise<{ model: string } | null> {
    let res: Response;
    try {
      res = await fetchFn(`${base}/readyz`, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(READY_TIMEOUT_MS) });
    } catch {
      return null;
    }
    if (res.status !== 200) return null;
    const body: unknown = await res.json().catch(() => null);
    if (!isRecord(body) || typeof body['model'] !== 'string' || body['model'] === '') {
      throw new EngineError('failed', 'forecast: the serving server is ready but does not name its model');
    }
    return { model: body['model'] };
  }

  async function waitReady(): Promise<{ model: string }> {
    for (;;) {
      const asked = now();
      const answer = await ready();
      waitLeftMs -= now() - asked;
      if (answer) return answer;
      if (waitLeftMs <= 0) throw new EngineError('unavailable', `forecast: the serving server was not ready in ${Math.round(readyWaitMs / 1000)} s`);
      await sleep(READY_STEP_MS);
      waitLeftMs -= READY_STEP_MS;
    }
  }

  async function once(series: EngineSeries[]): Promise<Outcome> {
    let res: Response;
    try {
      res = await fetchFn(`${base}/predict`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(requestBody(series, batchSize)),
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      const timedOut = e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError');
      return { kind: 'retry', error: new EngineError(timedOut ? 'failed' : 'unavailable', timedOut ? `forecast: no answer in ${timeoutMs} ms` : 'forecast: the serving server could not be reached') };
    }
    if (res.status === 400 || res.status === 413) return { kind: 'refused' };
    if (res.status === 503) return { kind: 'retry', error: new EngineError('unavailable', 'forecast: the serving server is not ready (503)') };
    if (res.status >= 500) return { kind: 'retry', error: new EngineError('failed', `forecast: the serving server failed (${res.status})`) };
    if (res.status !== 200) return { kind: 'fatal', error: new EngineError('failed', `forecast: unexpected status ${res.status}`) };
    try {
      return { kind: 'ok', rows: parseResponse(await res.json(), series) };
    } catch {
      return { kind: 'retry', error: new EngineError('failed', 'forecast: the answer is not the JSON of the contract') };
    }
  }

  async function send(series: EngineSeries[]): Promise<Map<string, number[][]>> {
    let nextServers = NEXT_SERVERS;
    for (let attempt = 0; ; attempt += 1) {
      const outcome = await once(series);
      if (outcome.kind === 'ok') return outcome.rows;
      if (outcome.kind === 'fatal') throw outcome.error;
      if (outcome.kind === 'refused') {
        if (series.length === 1) return new Map();
        const half = Math.ceil(series.length / 2);
        const rows = await send(series.slice(0, half));
        for (const [id, q] of await send(series.slice(half))) rows.set(id, q);
        return rows;
      }
      const wait = RETRY_WAITS_MS[attempt];
      if (wait !== undefined) {
        await sleep(wait);
        continue;
      }
      if (outcome.error.kind !== 'unavailable' || nextServers === 0) throw outcome.error;
      nextServers -= 1;
      await waitReady();
      attempt = -1;
    }
  }

  return {
    start: waitReady,
    async predict(series) {
      return series.length === 0 ? new Map() : send(series);
    },
    async finish() {
      if (finished) return;
      finished = true;
      try {
        await fetchFn(`${base}/finish`, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(READY_TIMEOUT_MS) });
      } catch {
        // a server that did not hear it ends by itself when no forecast comes for a while
      }
    },
  };
}
