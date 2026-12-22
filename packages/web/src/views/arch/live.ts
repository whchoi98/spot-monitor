import { REGIONS, type StatusResponse } from '@spot-monitor/shared';

export interface LiveTimes {
  /** when the Region that is furthest behind was last collected; null while a Region has no price yet */
  prices: number | null;
  /** when the last forecast run ended */
  forecast: number | null;
  /** how many series that run forecast */
  series: number | null;
}

/** What the map shows of the system as it is now. A value the status does not have is null, never a guess. */
export function liveTimes(status: StatusResponse | null): LiveTimes {
  const jobs = status?.jobs ?? [];
  const okAt = REGIONS.map((region) => jobs.find((job) => job.job === 'prices' && job.region === region.code)?.okAt ?? null);
  const forecast = jobs.find((job) => job.job === 'forecast');
  return {
    prices: okAt.every((at) => at != null) ? Math.min(...okAt) : null,
    forecast: forecast?.okAt ?? null,
    series: forecast?.okAt != null ? forecast.count : null,
  };
}
