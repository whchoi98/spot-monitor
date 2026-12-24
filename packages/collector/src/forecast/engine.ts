// What the forecast job needs from a model: series in, quantiles out. The HTTP client of the
// serving server (http.ts) and the engine of the tests implement it.

export interface EngineSeries {
  id: string;
  /** the time of the first value, epoch seconds; the values are GRID_SEC apart */
  start: number;
  values: number[];
}

export interface ForecastEngine {
  /** Waits until the server is ready and returns what it calls its model. */
  start(): Promise<{ model: string }>;
  /**
   * [P10, P50, P90] at each of PATH_STEPS, by series id. A series the answer does not hold has
   * failed. Throws EngineError when the request as a whole could not be answered.
   */
  predict(series: EngineSeries[]): Promise<Map<string, number[][]>>;
  /**
   * Says that no more forecasts are needed, so the server and its GPU can go. Never throws and
   * may be called more than once; nothing can be forecast after it.
   */
  finish(): Promise<void>;
}

/** `unavailable`: the server was not there or not ready. `failed`: it was there and the request failed. */
export class EngineError extends Error {
  constructor(readonly kind: 'unavailable' | 'failed', message: string) {
    super(message);
    this.name = 'EngineError';
  }
}

/** Sends the series in pieces of `chunk`, one after another, in the order they came. An EngineError of a piece ends the run. */
export async function predictAll(engine: ForecastEngine, series: EngineSeries[], chunk: number): Promise<{ rows: Map<string, number[][]>; requests: number }> {
  const rows = new Map<string, number[][]>();
  let requests = 0;
  for (let i = 0; i < series.length; i += chunk) {
    const answered = await engine.predict(series.slice(i, i + chunk));
    requests += 1;
    for (const [id, q] of answered) rows.set(id, q);
  }
  return { rows, requests };
}
