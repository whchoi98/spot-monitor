import { join } from 'node:path';
import { HOME_REGION, REGIONS } from '@spot-monitor/shared';
import type { InstanceSpec } from '@spot-monitor/shared';
import { FileObjectStore, MemoryTableStore, awsStores } from '@spot-monitor/store';
import type { ObjectStore, TableStore } from '@spot-monitor/store';
import { makeEc2Api } from './aws/ec2.js';
import { makePricingApi } from './aws/pricing.js';
import { makeHfApi } from './hf.js';
import type { HfApi } from './hf.js';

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
  return { ...common(), ...awsStores({ region: env['AWS_REGION'] ?? HOME_REGION, bucket, table }) };
}

/** Dependencies of a local run: files under dataDir instead of S3 and DynamoDB, live EC2 reads. */
export function localDeps(dataDir: string): Deps & { flush(): void } {
  const tablePath = join(dataDir, 'table.json');
  const table = MemoryTableStore.load(tablePath);
  return { ...common(), objects: new FileObjectStore(dataDir), table, flush: () => table.save(tablePath) };
}
