import { buildSummary, readExplanation } from '@spot-monitor/forecast';
import { DAY_SEC, REGION_SCORE_KEY, gridEnd, scoreConfigIdFor, scoreProfile, scoreSeriesId } from '@spot-monitor/shared';
import type { ForecastExplanation, ForecastResponse, ForecastSummary, InstanceCatalog, InstanceSpec } from '@spot-monitor/shared';
import type { TableStore } from '@spot-monitor/store';
import type { ObjectCache } from './objectCache.js';
import { Reuse } from './reuse.js';
import { RETENTION_DAYS, readSeries } from './series.js';

export type ScoreProfile = NonNullable<ForecastResponse['profile']>;

export interface ForecastData {
  /**
   * The forecast of one type in one Region, from the forecast object in memory and the stored
   * explanation. Null for a pair with neither a price nor a score forecast, for a type the Region
   * does not offer, and before the Region has a forecast object.
   */
  readForecast(type: string, region: string): Promise<ForecastSummary | null>;
  /**
   * The average placement score by weekday and hour (UTC) of the configuration the type belongs
   * to. Null when `readForecast` is null or nobody collects a score for the type.
   */
  readProfile(type: string, region: string): Promise<ScoreProfile | null>;
  /** An explanation this server just made: it is shown from now on without another read. */
  noteExplanation(type: string, region: string, explanation: ForecastExplanation): void;
}

/** An explanation another server made shows within a minute. */
const EXPLANATION = { ttlSec: 60, maxEntries: 2000 };
/** An average over up to 90 days moves little in ten minutes; one read covers 90 day items. */
const PROFILE = { ttlSec: 600, maxEntries: 1000 };

const own = <T>(record: Record<string, T>, key: string): T | undefined => (Object.hasOwn(record, key) ? record[key] : undefined);

interface Built {
  summary: ForecastSummary;
  catalog: InstanceCatalog;
  spec: InstanceSpec;
  /** the score configuration of the type when the forecast run knows it: forecast or left out with a reason */
  configId: string | null;
}

/**
 * Reads the forecasts for the API. The numbers come from the objects the forecast job wrote; this
 * server never asks the serving server. The table is read for the explanation of a pair (once a
 * minute) and for the score history of a configuration (once in ten minutes), and only for names
 * the catalog and the forecast object have, so made-up names cost no read.
 */
export function createForecastData(o: { cache: ObjectCache; table: TableStore; now(): number }): ForecastData {
  const explanations = new Reuse<ForecastExplanation | null>({ ...EXPLANATION, now: o.now });
  const profiles = new Reuse<ScoreProfile>({ ...PROFILE, now: o.now });
  const pair = (type: string, region: string): string => `${region}|${type}`;

  function build(type: string, region: string): Built | null {
    const forecast = o.cache.forecast(region);
    const catalog = o.cache.catalog();
    if (!forecast || !catalog) return null;
    const regionCatalog = own(catalog.regions, region);
    const spec = own(catalog.specs, type);
    const offered = regionCatalog ? own(regionCatalog.offerings, type) : undefined;
    if (!regionCatalog || !spec || !offered) return null;

    const id = scoreConfigIdFor(spec);
    // the forecast run names every configuration it read, with a forecast or with the reason it has none
    const configId = own(forecast.scores, id) !== undefined || own(forecast.skipped, scoreSeriesId(region, id)) !== undefined ? id : null;
    const azs = offered.flatMap((azId) => {
      const az = own(regionCatalog.azs, azId);
      return az === undefined ? [] : [{ az, azId }];
    });
    const summary = buildSummary({
      type, region, forecast,
      status: { scoreConfigId: configId, azs },
      scoreConfigs: configId === null ? {} : { [configId]: { kind: configId.startsWith('f:') ? 'family' : 'type' } },
      accuracy: o.cache.accuracy(),
      gpu: spec.gpu != null,
      explanation: null,
    });
    if (summary.price === null && summary.score === null) return null;
    return { summary, catalog, spec, configId };
  }

  return {
    async readForecast(type, region) {
      const built = build(type, region);
      if (!built) return null;
      const explanation = await explanations.get(pair(type, region), () => readExplanation(o.table, region, type));
      return { ...built.summary, explanation };
    },
    async readProfile(type, region) {
      const built = build(type, region);
      if (!built || built.configId === null) return null;
      const { catalog, configId } = built;
      return profiles.get(pair(configId, region), async () => {
        const to = gridEnd(o.now());
        const series = await readSeries(o.table, catalog, { kind: 'score', region, config: configId, days: RETENTION_DAYS }, o.now());
        const points = (series.find((s) => s.azId === REGION_SCORE_KEY) ?? series[0])?.points ?? [];
        return scoreProfile(points, to - RETENTION_DAYS * DAY_SEC, to);
      });
    },
    noteExplanation(type, region, explanation) {
      explanations.set(pair(type, region), explanation);
    },
  };
}
