import { join } from 'node:path';
import { effortOf, fixedExplainer, makeBedrockExplainer } from '@spot-monitor/forecast';
import type { Explainer } from '@spot-monitor/forecast';
import { HOME_REGION, REGIONS } from '@spot-monitor/shared';
import type { InstanceSpec } from '@spot-monitor/shared';
import { FileObjectStore, MemoryTableStore, awsStores } from '@spot-monitor/store';
import type { ObjectStore, TableStore } from '@spot-monitor/store';
import { makeEc2Api } from './aws/ec2.js';
import { makePricingApi } from './aws/pricing.js';
import { EngineError } from './forecast/engine.js';
import type { ForecastEngine } from './forecast/engine.js';
import { makeHttpEngine } from './forecast/http.js';
import { makeHfApi } from './hf.js';
import type { HfApi } from './hf.js';
import { fakeEngine } from './testing/fakes.js';

export interface SpotPriceRecord {
  type: string;
  az: string;
  /** when the price took effect, epoch seconds */
  ts: number;
  price: number;
}

export interface Ec2Api {
  /** One array per response page, Linux/UNIX only. */
  spotPriceHistory(region: string, args: { startTime: Date; endTime?: Date; instanceTypes?: string[] }): AsyncIterable<SpotPriceRecord[]>;
  /**
   * Placement scores of the named regions for one request configuration (target capacity 1
   * instance), one score per region. A region the service leaves out of its answer is missing here.
   * `via` is the regional endpoint that is asked.
   */
  regionScores(regions: string[], instanceTypes: string[], via: string): Promise<Array<{ region: string; score: number }>>;
  /** Types that support Spot. */
  instanceTypes(region: string): Promise<InstanceSpec[]>;
  offerings(region: string): Promise<Array<{ type: string; azId: string }>>;
  zones(region: string): Promise<Array<{ azId: string; az: string }>>;
}

export interface PricingApi {
  /** type -> On-Demand USD per hour, Linux, shared tenancy */
  onDemandLinux(region: string): Promise<Record<string, number>>;
}

export interface Deps {
  ec2: Ec2Api;
  pricing: PricingApi;
  /** Hugging Face reads of the models job */
  hf: HfApi;
  objects: ObjectStore;
  table: TableStore;
  fetchJson(url: string): Promise<unknown>;
  /** epoch seconds */
  now(): number;
  log(line: object): void;
  regions: string[];
  /** the model the forecast job sends its series to */
  engine: ForecastEngine;
  /** writes the explanation of a forecast */
  explainer: Explainer;
  /** how many explanations may be made in a UTC day, by the job and the visitors together */
  explainPerDay: number;
}

/** The daily limit of explanations when FORECAST_PER_DAY is not set. */
export const DEFAULT_EXPLAIN_PER_DAY = 300;

/**
 * What only the forecast job uses, from the environment. Nothing is called or checked before the
 * job uses it: without CHRONOS_URL the engine fails at its start, before any request; a wrong
 * FORECAST_EFFORT fails the first explanation.
 */
export function forecastDeps(env: NodeJS.ProcessEnv): Pick<Deps, 'engine' | 'explainer' | 'explainPerDay'> {
  const url = env['CHRONOS_URL'];
  const noServer: ForecastEngine = {
    start: async () => {
      throw new EngineError('unavailable', 'CHRONOS_URL is not set');
    },
    predict: async () => {
      throw new EngineError('unavailable', 'CHRONOS_URL is not set');
    },
    finish: async () => {},
  };
  let explainer: Explainer | null = null;
  // an empty value is an unset one, as the API reads it: Number('') would be 0, which turns the explanations off
  const raw = env['FORECAST_PER_DAY']?.trim();
  const perDay = raw ? Number(raw) : Number.NaN;
  return {
    engine: url ? makeHttpEngine({ url }) : noServer,
    explainer: {
      explain: async (input) => {
        explainer ??= makeBedrockExplainer({ region: env['AWS_REGION'] ?? HOME_REGION, effort: effortOf(env['FORECAST_EFFORT']) });
        return explainer.explain(input);
      },
    },
    explainPerDay: Number.isInteger(perDay) && perDay >= 0 ? perDay : DEFAULT_EXPLAIN_PER_DAY,
  };
}

async function fetchJson(url: string): Promise<unknown> {
  const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`GET ${url} returned ${res.status}`);
  return res.json();
}

function common(): Pick<Deps, 'ec2' | 'pricing' | 'hf' | 'fetchJson' | 'now' | 'log' | 'regions'> {
  return {
    ec2: makeEc2Api(),
    pricing: makePricingApi(),
    hf: makeHfApi(),
    fetchJson,
    now: () => Math.floor(Date.now() / 1000),
    log: (line) => console.log(JSON.stringify(line)),
    regions: REGIONS.map((r) => r.code),
  };
}

/** Dependencies of a deployed run: S3 and DynamoDB named by BUCKET_NAME and TABLE_NAME. */
export function liveDeps(env: NodeJS.ProcessEnv): Deps {
  const bucket = env['BUCKET_NAME'];
  const table = env['TABLE_NAME'];
  if (!bucket || !table) throw new Error('BUCKET_NAME and TABLE_NAME must be set (or pass --data-dir for a local run)');
  return { ...common(), ...awsStores({ region: env['AWS_REGION'] ?? HOME_REGION, bucket, table }), ...forecastDeps(env) };
}

/**
 * Dependencies of a local run: files under dataDir instead of S3 and DynamoDB, live EC2 reads.
 * The forecast job gets the engine and the explainer that call no model.
 */
export function localDeps(dataDir: string): Deps & { flush(): void } {
  const tablePath = join(dataDir, 'table.json');
  const table = MemoryTableStore.load(tablePath);
  return {
    ...common(), objects: new FileObjectStore(dataDir), table, flush: () => table.save(tablePath),
    engine: fakeEngine(), explainer: fixedExplainer(), explainPerDay: DEFAULT_EXPLAIN_PER_DAY,
  };
}
