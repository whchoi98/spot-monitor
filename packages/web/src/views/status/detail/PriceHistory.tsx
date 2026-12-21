import { usePrefs } from '../../../app/prefs.js';
import { CandleChart } from './CandleChart.js';
import { HistoryChart, seriesPath } from './HistoryChart.js';

/** how a price history is drawn: a line per AZ, or a candle per day for the highlighted AZ */
export type PriceView = 'line' | 'candle';

interface PriceHistoryProps {
  regionCode: string;
  type: string;
  days: number;
  /** when the prices of the region were last collected */
  pricesAt: number | null;
  highlight: string | null;
  view?: PriceView;
}

/** The Spot price of a type over the chosen period: every AZ of the region as lines, or the highlighted AZ as candles. */
export function PriceHistory({ regionCode, type, days, pricesAt, highlight, view = 'line' }: PriceHistoryProps) {
  const { t } = usePrefs();
  if (view === 'candle') return <CandleChart regionCode={regionCode} type={type} days={days} pricesAt={pricesAt} highlight={highlight} />;
  return (
    <HistoryChart
      kind="price"
      title="detail.priceHistory"
      path={seriesPath('price', regionCode, type, days)}
      regionCode={regionCode}
      days={days}
      collectedAt={pricesAt}
      highlight={highlight}
      label={t('detail.priceChartLabel', { region: regionCode, type, n: days })}
      syncId={`detail:${regionCode}:${type}`}
    />
  );
}
