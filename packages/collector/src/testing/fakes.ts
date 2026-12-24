// Test helpers: fixtures recorded by scripts/record-fixtures.sh and in-memory dependencies.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { InstanceTypeInfo } from '@aws-sdk/client-ec2';
import { fixedExplainer } from '@spot-monitor/forecast';
import type { Explainer } from '@spot-monitor/forecast';
import { PATH_STEPS } from '@spot-monitor/shared';
import type { InstanceCatalog } from '@spot-monitor/shared';
import { INSTANCE_CATALOG_KEY, MemoryObjectStore, MemoryTableStore, writeJsonGz } from '@spot-monitor/store';
import { toInstanceSpec } from '../aws/ec2.js';
import type { Deps, Ec2Api, PricingApi, SpotPriceRecord } from '../deps.js';
import { EngineError } from '../forecast/engine.js';
import type { EngineSeries, ForecastEngine } from '../forecast/engine.js';
import { HfError } from '../hf.js';
import type { HfApi } from '../hf.js';

const FIXTURES = fileURLToPath(new URL('../../../../fixtures/', import.meta.url));

export function fixture<T>(rel: string): T {
  return JSON.parse(readFileSync(`${FIXTURES}${rel}`, 'utf8')) as T;
}

export const FIXTURE_REGIONS = ['ap-northeast-2', 'us-east-1'];

export function rawInstanceType(type: string, region = 'ap-northeast-2'): InstanceTypeInfo {
  const all = fixture<{ InstanceTypes: InstanceTypeInfo[] }>(`ec2/instance-types.${region}.json`).InstanceTypes;
  const found = all.find((t) => t.InstanceType === type);
  if (!found) throw new Error(`no fixture for ${type}`);
  return found;
}

export function fixturePrices(region: string): SpotPriceRecord[] {
  const raw = fixture<{ SpotPriceHistory: Array<{ InstanceType: string; AvailabilityZone: string; SpotPrice: string; Timestamp: string }> }>(
    `ec2/spot-price-history.${region}.json`,
  ).SpotPriceHistory;
  return raw.map((r) => ({ type: r.InstanceType, az: r.AvailabilityZone, ts: Math.floor(Date.parse(r.Timestamp) / 1000), price: Number(r.SpotPrice) }));
}

/** EC2 reads answered from the fixtures. A region without fixtures answers with empty lists. */
export function fakeEc2(overrides: Partial<Ec2Api> = {}): Ec2Api {
  const has = (region: string) => FIXTURE_REGIONS.includes(region);
  return {
    async *spotPriceHistory(region) {
      if (has(region)) yield fixturePrices(region);
    },
    async regionScores() {
      return [];
    },
    async instanceTypes(region) {
      if (!has(region)) return [];
      return fixture<{ InstanceTypes: InstanceTypeInfo[] }>(`ec2/instance-types.${region}.json`).InstanceTypes.map(toInstanceSpec);
    },
    async offerings(region) {
      if (!has(region)) return [];
      return fixture<{ InstanceTypeOfferings: Array<{ InstanceType: string; Location: string }> }>(
        `ec2/offerings.${region}.json`,
      ).InstanceTypeOfferings.map((o) => ({ type: o.InstanceType, azId: o.Location }));
    },
    async zones(region) {
      if (!has(region)) return [];
      return fixture<{ AvailabilityZones: Array<{ ZoneId: string; ZoneName: string }> }>(`ec2/zones.${region}.json`).AvailabilityZones.map(
        (z) => ({ azId: z.ZoneId, az: z.ZoneName }),
      );
    },
    ...overrides,
  };
}

export interface FakeDeps extends Deps {
  objects: MemoryObjectStore;
  table: MemoryTableStore;
  logs: object[];
  clock: { now: number };
}

/** Hugging Face without any repository: every model is refused as one that is not there. */
const NO_HF: HfApi = {
  model: async () => {
    throw new HfError(401);
  },
  config: async () => null,
};

export function fakeDeps(
  o: {
    regions?: string[]; now?: number; ec2?: Partial<Ec2Api>; pricing?: PricingApi; hf?: HfApi; fetchJson?: Deps['fetchJson'];
    engine?: ForecastEngine; explainer?: Explainer; explainPerDay?: number;
  } = {},
): FakeDeps {
  const clock = { now: o.now ?? 1_797_700_000 };
  const logs: object[] = [];
  return {
    ec2: fakeEc2(o.ec2),
    pricing: o.pricing ?? { onDemandLinux: async () => ({ 'c6g.large': 0.077, 'm7g.large': 0.1 }) },
    hf: o.hf ?? NO_HF,
    objects: new MemoryObjectStore(),
    table: new MemoryTableStore(),
    fetchJson: o.fetchJson ?? (async () => ({})),
    now: () => clock.now,
    log: (line) => void logs.push(line),
    regions: o.regions ?? FIXTURE_REGIONS,
    logs,
    clock,
    engine: o.engine ?? fakeEngine(),
    explainer: o.explainer ?? fixedExplainer(),
    explainPerDay: o.explainPerDay ?? 300,
  };
}

/** Writes a catalog with an empty entry for each region, for tests of a job that rebuilds the snapshot. */
export async function seedEmptyCatalog(deps: FakeDeps): Promise<void> {
  const catalog: InstanceCatalog = { builtAt: 1, specs: {}, regions: Object.fromEntries(deps.regions.map((r) => [r, { azs: {}, offerings: {}, onDemand: {} }])) };
  await writeJsonGz(deps.objects, INSTANCE_CATALOG_KEY, catalog);
}

/**
 * A forecast engine without a model: at every stored step it answers 0.95, 1 and 1.08 times the
 * last value of a series. `down` makes start fail as a server that is not there, `fail` decides
 * per request whether it fails, `drop` names series it leaves out of its answers. `finished`
 * counts how often the job said that it needs no more forecasts.
 */
export function fakeEngine(
  o: { model?: string; down?: boolean; fail?(series: EngineSeries[]): 'unavailable' | 'failed' | null; drop?: string[] } = {},
): ForecastEngine & { calls: EngineSeries[][]; finished: number } {
  const calls: EngineSeries[][] = [];
  let ended = false;
  return {
    calls,
    finished: 0,
    async finish() {
      ended = true;
      this.finished += 1;
    },
    async start() {
      if (o.down) throw new EngineError('unavailable', 'forecast: the serving server was not ready');
      ended = false;
      return { model: o.model ?? 'chronos-3-base@test' };
    },
    async predict(series) {
      if (ended) throw new EngineError('unavailable', 'forecast: the serving server has ended');
      calls.push(series);
      const kind = o.fail?.(series) ?? null;
      if (kind) throw new EngineError(kind, `forecast: ${kind}`);
      const rows = new Map<string, number[][]>();
      for (const s of series) {
        if (o.drop?.includes(s.id)) continue;
        const last = s.values[s.values.length - 1] as number;
        rows.set(s.id, PATH_STEPS.map(() => [last * 0.95, last, last * 1.08]));
      }
      return rows;
    },
  };
}
