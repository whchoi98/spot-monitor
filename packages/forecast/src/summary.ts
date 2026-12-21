import { ACCURACY_MIN_SAMPLES, FORECAST_HORIZONS, accuracyOf, configKey, lowestAz, pairKey, priceSeriesId, scoreSeriesId, toSeriesForecast } from '@spot-monitor/shared';
import type {
  AccuracyFile, AzForecast, AzStatus, EvalCell, ForecastAccuracy, ForecastExplanation, ForecastSummary, Horizon, RegionForecast, ScoreConfigInfo,
} from '@spot-monitor/shared';

type Cells = Partial<Record<Horizon, EvalCell>>;

/** The errors of a series per horizon: its own with enough samples, else those of its group; none without samples. */
function accuracyRows(own: Cells | undefined, group: Cells | undefined): ForecastAccuracy[] {
  const out: ForecastAccuracy[] = [];
  for (const horizon of FORECAST_HORIZONS) {
    const mine = own?.[horizon];
    const shared = group?.[horizon];
    if (mine && mine.n >= ACCURACY_MIN_SAMPLES) out.push(accuracyOf(mine, horizon, 'own'));
    else if (shared && shared.n > 0) out.push(accuracyOf(shared, horizon, 'group'));
  }
  return out;
}

/**
 * The forecast of one type in one Region as the screen, the chatbot and the explanation get it,
 * from the forecast object of the Region. `status` is the type in the snapshot of the Region: it
 * gives the AZ ids and the score configuration. A value carried over from an earlier run keeps
 * its own forecast time, and `generatedAt` is the oldest forecast time among the prices of the
 * type: what an explanation is based on and what the screen calls old.
 */
export function buildSummary(o: {
  type: string;
  region: string;
  forecast: RegionForecast;
  status: { scoreConfigId: string | null; azs: Array<Pick<AzStatus, 'az' | 'azId'>> } | null;
  scoreConfigs: Record<string, Pick<ScoreConfigInfo, 'kind'>>;
  accuracy: AccuracyFile | null;
  /** which group the price errors of the type belong to */
  gpu: boolean;
  explanation: ForecastExplanation | null;
}): ForecastSummary {
  const { type, region, forecast } = o;
  const stored = forecast.prices[type] ?? {};
  const azs: AzForecast[] = Object.keys(stored)
    .sort()
    .map((name) => {
      const s = stored[name] as RegionForecast['prices'][string][string];
      return { ...toSeriesForecast(s, s.at ?? forecast.generatedAt, 'price'), az: name, azId: o.status?.azs.find((a) => a.az === name)?.azId ?? '' };
    });
  const skipped: NonNullable<ForecastSummary['price']>['skipped'] = [];
  for (const a of [...(o.status?.azs ?? [])].sort((x, y) => (x.az < y.az ? -1 : x.az > y.az ? 1 : 0))) {
    const reason = forecast.skipped[priceSeriesId(region, type, a.az)];
    if (reason && !stored[a.az]) skipped.push({ az: a.az, reason });
  }

  const configId = o.status?.scoreConfigId ?? null;
  const scoreSeries = configId === null ? undefined : forecast.scores[configId];
  const score: ForecastSummary['score'] =
    configId !== null && scoreSeries
      ? { ...toSeriesForecast(scoreSeries, scoreSeries.at ?? forecast.generatedAt, 'score'), configId, kind: o.scoreConfigs[configId]?.kind ?? 'type' }
      : null;
  const scoreMissing: ForecastSummary['scoreMissing'] =
    configId === null ? 'no-config' : score ? null : (forecast.skipped[scoreSeriesId(region, configId)] ?? 'short');

  const accuracy = o.accuracy;
  return {
    type,
    region,
    model: forecast.model,
    generatedAt: Math.min(forecast.generatedAt, ...Object.values(stored).map((s) => s.at ?? forecast.generatedAt)),
    price: azs.length > 0 || skipped.length > 0 ? { azs, lowestAz: lowestAz(azs), skipped } : null,
    score,
    scoreMissing,
    explanation: o.explanation,
    accuracy: {
      price: accuracy && azs.length > 0 ? accuracyRows(accuracy.price.own[pairKey(region, type)], o.gpu ? accuracy.price.gpu : accuracy.price.general) : [],
      score: accuracy && configId !== null ? accuracyRows(accuracy.score.own[configKey(region, configId)], accuracy.score.all) : [],
    },
  };
}
