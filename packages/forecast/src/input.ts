import { INTERRUPTION_LABELS } from '@spot-monitor/shared';
import type { Direction, ForecastAccuracy, ForecastSummary, Horizon, InstanceSpec, Interruption, PriceStats, SeriesForecast } from '@spot-monitor/shared';

/**
 * What the model that writes the explanation is given about one type in one Region: the forecast
 * numbers, what the price did in the last 90 days, and how far earlier forecasts were off. It is
 * sent as JSON, so it holds only what a sentence may be based on.
 */
export interface ExplainInput {
  type: string;
  region: string;
  spec: { vcpu: number; memGiB: number; gpu: string | null };
  /** USD per hour */
  onDemand: number | null;
  /** the interruption range of the Region, such as 5-10% */
  interruption: string | null;
  /** of the Region; `h24` and `h7d` are [P10, P50, P90] */
  score: { last: number; h24: number[]; h7d: number[]; historyDays: number } | null;
  azs: Array<{
    az: string;
    last: number;
    /** the discount against On-Demand now, in percent */
    savingsPct: number | null;
    historyDays: number;
    stats: PriceStats | null;
    /** [P10, P50, P90] 24 hours ahead */
    h24: number[];
    /** [P10, P50, P90] 7 days ahead */
    h7d: number[];
    direction24: Direction;
    direction7d: Direction;
  }>;
  /** of the price forecasts */
  accuracy: ForecastAccuracy[];
}

const at = (f: SeriesForecast, horizon: Horizon) => f.horizons.find((h) => h.horizon === horizon);
const quantiles = (f: SeriesForecast, horizon: Horizon): number[] => {
  const h = at(f, horizon);
  return h ? [h.low, h.mid, h.high] : [];
};
const round1 = (v: number): number => Math.round(v * 10) / 10;

export function buildExplainInput(o: {
  summary: ForecastSummary;
  spec: InstanceSpec;
  onDemand: number | null;
  interruption: Interruption | null;
  /** by AZ name */
  stats: Record<string, PriceStats | null>;
}): ExplainInput {
  const { summary, spec, onDemand } = o;
  return {
    type: summary.type,
    region: summary.region,
    spec: {
      vcpu: spec.vcpu,
      memGiB: round1(spec.memMiB / 1024),
      gpu: spec.gpu ? `${spec.gpu.count} x ${spec.gpu.maker} ${spec.gpu.name}` : null,
    },
    onDemand,
    interruption: o.interruption == null ? null : (INTERRUPTION_LABELS[o.interruption] ?? null),
    score: summary.score
      ? { last: summary.score.last, h24: quantiles(summary.score, '24h'), h7d: quantiles(summary.score, '7d'), historyDays: summary.score.historyDays }
      : null,
    azs: (summary.price?.azs ?? []).map((az) => ({
      az: az.az,
      last: az.last,
      savingsPct: onDemand != null && onDemand > 0 ? round1((1 - az.last / onDemand) * 100) : null,
      historyDays: az.historyDays,
      stats: o.stats[az.az] ?? null,
      h24: quantiles(az, '24h'),
      h7d: quantiles(az, '7d'),
      direction24: at(az, '24h')?.direction ?? 'flat',
      direction7d: at(az, '7d')?.direction ?? 'flat',
    })),
    accuracy: summary.accuracy.price,
  };
}
