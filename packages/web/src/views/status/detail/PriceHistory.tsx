import { usePrefs } from '../../../app/prefs.js';
import { HistoryChart, seriesPath } from './HistoryChart.js';

interface PriceHistoryProps {
  regionCode: string;
  type: string;
  days: number;
  /** when the prices of the region were last collected */
  pricesAt: number | null;
  highlight: string | null;
}

/** The Spot price of a type in every AZ of a region over the chosen period. */
export function PriceHistory({ regionCode, type, days, pricesAt, highlight }: PriceHistoryProps) {
  const { t } = usePrefs();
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
