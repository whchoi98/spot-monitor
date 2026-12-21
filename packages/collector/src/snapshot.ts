import { DAY_SEC, REGION_SCORE_KEY, WEEK_SEC, scoreConfigIdFor, trendTimes, valueAt } from '@spot-monitor/shared';
import type { AzStatus, InstanceCatalog, RegionSnapshot, ScoreConfigInfo, TypeStatus } from '@spot-monitor/shared';
import {
  ADVISOR_LAYER_KEY, INSTANCE_CATALOG_KEY, PK_SCORE_CONFIG, pricesLayerKey, readJsonGz, scoresLayerKey, snapshotKey, writeJsonGz,
} from '@spot-monitor/store';
import type { Deps } from './deps.js';
import type { AdvisorLayer, PricesLayer, ScoresLayer } from './layers.js';
import { errorText } from './runJob.js';
import type { ScoreConfigState } from './scoreConfigs.js';

export interface SnapshotInput {
  catalog: InstanceCatalog;
  prices: PricesLayer | null;
  scores: ScoresLayer | null;
  advisor: AdvisorLayer | null;
  /** configId -> configuration, for this region */
  configs: Record<string, ScoreConfigInfo>;
}

/**
 * Joins the catalog with the newest values of each layer. The catalog decides which types and
 * AZs appear: a value for anything else is left out, and an offered AZ without a value gets null.
 * A type gets the score of the region, and only while its configuration is active.
 * The earlier prices and the trend are measured back from the time the prices were collected, not
 * from the time the snapshot is built: they mean the same while the prices job is stopped.
 */
export function buildSnapshot(region: string, input: SnapshotInput, now: number): RegionSnapshot {
  const { catalog, prices, scores, advisor, configs } = input;
  const offered = catalog.regions[region];
  if (!offered) throw new Error(`snapshot: catalog has no entry for ${region}`);
  const interruptions = advisor?.regions[region];
  /** configurations that an offered type uses; a state item of a type that left the catalog stays out */
  const used: Record<string, ScoreConfigInfo> = {};

  const types: TypeStatus[] = Object.keys(offered.offerings)
    .sort()
    .map((type) => {
      const spec = catalog.specs[type];
      const configId = spec ? scoreConfigIdFor(spec) : null;
      const config = configId === null ? undefined : configs[configId];
      if (configId !== null && config) used[configId] = config;
      const regionScore = configId !== null && config?.state === 'active' ? scores?.latest[configId]?.[REGION_SCORE_KEY] : undefined;
      const typePrices = prices?.latest[type];
      const typeWindow = prices?.window?.[type];
      const azs: AzStatus[] = [];
      for (const azId of offered.offerings[type] ?? []) {
        const az = offered.azs[azId];
        if (az === undefined) continue;
        const price = typePrices?.[az];
        const past = typeWindow?.[az];
        azs.push({
          az, azId, spot: price?.[1] ?? null, spotAt: price?.[0] ?? null, score: null, scoreAt: null,
          spot1d: past && prices ? valueAt(past, prices.updatedAt - DAY_SEC) : null,
          spot7d: past && prices ? valueAt(past, prices.updatedAt - WEEK_SEC) : null,
        });
      }
      azs.sort((a, b) => (a.az < b.az ? -1 : a.az > b.az ? 1 : 0));
      let trend: Array<number | null> = [];
      if (typeWindow && prices) {
        const series = azs.map((a) => typeWindow[a.az]).filter((p) => p !== undefined);
        trend = trendTimes(prices.updatedAt).map((t) => {
          let min: number | null = null;
          for (const points of series) {
            const v = valueAt(points, t);
            if (v !== null && (min === null || v < min)) min = v;
          }
          return min;
        });
        if (trend.every((v) => v === null)) trend = [];
      }
      return {
        type,
        od: offered.onDemand[type] ?? null,
        interruption: interruptions?.[type]?.r ?? null,
        scoreConfigId: config ? configId : null,
        score: regionScore?.[1] ?? null,
        scoreAt: regionScore?.[0] ?? null,
        azs,
        trend,
      };
    });

  return {
    region,
    builtAt: now,
    pricesAt: prices?.updatedAt ?? null,
    scoresAt: scores?.updatedAt ?? null,
    advisorAt: advisor?.fetchedAt ?? null,
    catalogAt: catalog.builtAt,
    scoreConfigs: used,
    types,
  };
}

/** Rebuilds the snapshot of one region from the catalog, the three layers and the configuration states. */
export async function writeSnapshot(deps: Deps, region: string): Promise<void> {
  const [catalog, prices, scores, advisor, states] = await Promise.all([
    readJsonGz<InstanceCatalog>(deps.objects, INSTANCE_CATALOG_KEY),
    readJsonGz<PricesLayer>(deps.objects, pricesLayerKey(region)),
    readJsonGz<ScoresLayer>(deps.objects, scoresLayerKey(region)),
    readJsonGz<AdvisorLayer>(deps.objects, ADVISOR_LAYER_KEY),
    deps.table.queryItems<ScoreConfigState>(PK_SCORE_CONFIG, `${region}#`),
  ]);
  if (!catalog) throw new Error('snapshot: catalog missing');
  const configs: Record<string, ScoreConfigInfo> = {};
  for (const s of states) configs[s.sk.slice(region.length + 1)] = { kind: s.kind, types: s.types, state: s.state, reason: s.reason };
  const now = deps.now();
  const snapshot = buildSnapshot(region, { catalog, prices, scores, advisor, configs }, now);
  await writeJsonGz(deps.objects, snapshotKey(region), snapshot, { 'built-at': String(now) });
}

/** For a job that is not split by region: tries every region, then fails when any snapshot could not be written. */
export async function writeSnapshots(deps: Deps): Promise<void> {
  const failed: Array<{ region: string; err: unknown }> = [];
  await Promise.all(
    deps.regions.map(async (region) => {
      try {
        await writeSnapshot(deps, region);
      } catch (err) {
        failed.push({ region, err });
      }
    }),
  );
  if (failed.length === 0) return;
  failed.sort((a, b) => (a.region < b.region ? -1 : 1));
  throw new Error(`snapshot failed for ${failed.map((f) => f.region).join(', ')}: ${errorText(failed[0]?.err)}`);
}
