import type { ForecastAccuracy, ForecastSummary, Horizon } from '@spot-monitor/shared';

export interface AccuracyBar {
  /** the model, "the value does not change", "the average of the last 7 days" */
  id: 'model' | 'prev' | 'avg7';
  /** mean absolute error in percent */
  pct: number;
  /** length of the bar, 0 to 1: the largest error of the same kind is 1 */
  share: number;
}

export interface AccuracyGroup {
  kind: 'price' | 'score';
  horizon: Horizon;
  n: number;
  /** how many of the samples were computed later for a time in the past */
  backtestN: number;
  scope: ForecastAccuracy['scope'];
  bars: AccuracyBar[];
  /** the model against the better of the two simple forecasts, by the numbers the screen shows */
  verdict: 'better' | 'worse' | 'same';
}

/** An error as the screen shows it: one decimal. */
const shown = (pct: number): number => Math.round(pct * 10);

function verdictOf(row: ForecastAccuracy): AccuracyGroup['verdict'] {
  const model = shown(row.mape);
  const simple = shown(Math.min(row.mapePrev, row.mapeAvg7));
  if (model === simple) return 'same';
  return model < simple ? 'better' : 'worse';
}

/** The errors of a forecast beside those of the two simple ones, by kind and horizon. The bars of one kind share one scale. */
export function accuracyGroups(summary: ForecastSummary | null): AccuracyGroup[] {
  if (!summary) return [];
  return (['price', 'score'] as const).flatMap((kind) => {
    const rows = summary.accuracy[kind].filter((row) => row.n > 0 && [row.mape, row.mapePrev, row.mapeAvg7].every(Number.isFinite));
    const longest = Math.max(0, ...rows.flatMap((row) => [row.mape, row.mapePrev, row.mapeAvg7]));
    const bar = (id: AccuracyBar['id'], pct: number): AccuracyBar => ({ id, pct, share: longest > 0 ? pct / longest : 0 });
    return rows.map((row) => ({ kind, horizon: row.horizon, n: row.n, backtestN: row.backtestN, scope: row.scope, bars: [bar('model', row.mape), bar('prev', row.mapePrev), bar('avg7', row.mapeAvg7)], verdict: verdictOf(row) }));
  });
}
