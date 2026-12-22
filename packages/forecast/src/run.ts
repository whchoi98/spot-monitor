import type { ForecastExplanation } from '@spot-monitor/shared';
import type { TableStore } from '@spot-monitor/store';
import type { ExplainFailure, Explainer } from './explain.js';
import type { ExplainInput } from './input.js';
import type { Limits } from './limits.js';
import { readExplanation, writeExplanation } from './records.js';

export interface ExplainOutcome {
  /** the new explanation, or the stored one when none was made */
  explanation: ForecastExplanation | null;
  made: boolean;
  refused: 'limit-day' | 'limit-visitor' | 'limit-address' | 'failed' | null;
  /** why the call failed, for the log */
  failure?: ExplainFailure;
  /** of a call that failed: false only when it is known that the request used no tokens */
  billed?: boolean;
  /** the tokens of a call that made an explanation */
  usage?: { input: number; output: number };
}

export interface ExplainDeps {
  table: TableStore;
  explainer: Explainer;
  limits: Limits;
  now(): number;
  /** an explanation younger than this is returned as it is */
  cacheSec: number;
}

export interface ExplainRequest {
  type: string;
  region: string;
  /** null for a run of the daily list */
  visitor: string | null;
  /** the forecast time of the numbers */
  basedOn: number;
  /** the AZ with the lowest price now */
  lowestNowAz: string;
  /** Read only when a call is made. */
  input(): Promise<ExplainInput>;
}

// The calls in progress of this process, by table and pair: requests of one pair share one call.
const running = new WeakMap<TableStore, Map<string, Promise<ExplainOutcome>>>();

/**
 * Returns the explanation of a pair: the stored one when it is young enough, else a new one when
 * the limits allow it. A call that fails stores nothing; its count is kept unless it is known
 * that it used no tokens.
 */
export function runExplain(deps: ExplainDeps, req: ExplainRequest): Promise<ExplainOutcome> {
  let calls = running.get(deps.table);
  if (!calls) {
    calls = new Map();
    running.set(deps.table, calls);
  }
  const key = `${req.region}#${req.type}`;
  const shared = calls.get(key);
  if (shared) return shared;
  const mine = calls;
  const call = explainOnce(deps, req).finally(() => {
    mine.delete(key);
  });
  calls.set(key, call);
  return call;
}

async function explainOnce(deps: ExplainDeps, req: ExplainRequest): Promise<ExplainOutcome> {
  const at = deps.now();
  const stored = await readExplanation(deps.table, req.region, req.type);
  if (stored && at - stored.madeAt < deps.cacheSec) return { explanation: stored, made: false, refused: null };

  const reserved = await deps.limits.reserve(req.visitor, at);
  if (!reserved.ok) return { explanation: stored, made: false, refused: reserved.reason };

  let input: ExplainInput;
  try {
    input = await req.input();
  } catch (error) {
    await deps.limits.release(req.visitor, at);
    throw error;
  }
  const result = await deps.explainer.explain(input);
  if (!result.ok) {
    if (!result.billed) await deps.limits.release(req.visitor, at);
    return { explanation: stored, made: false, refused: 'failed', failure: result.reason, billed: result.billed };
  }
  const explanation: ForecastExplanation = { madeAt: deps.now(), basedOn: req.basedOn, ...result.value };
  await writeExplanation(deps.table, req.region, req.type, { ...explanation, lowestNowAz: req.lowestNowAz });
  return { explanation, made: true, refused: null, usage: result.usage };
}
