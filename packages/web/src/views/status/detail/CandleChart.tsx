import { useMemo, type ReactNode } from 'react';
import { CandlestickChart } from 'ztd-charts';
import { DAY_SEC, formatUsd, type SeriesResponse } from '@spot-monitor/shared';
import { directionColors } from '../../../app/chartTheme.js';
import { usePrefs } from '../../../app/prefs.js';
import { reloadResource, useResource } from '../../../app/useResource.js';
import { azSuffix, loadState } from '../regionState.js';
import { dailyCandles, localStartOfDay, type Candle } from './candles.js';
import styles from './detail.module.css';
import { SERIES_REFRESH_MS, seriesPath } from './HistoryChart.js';

/** the periods of the moving averages of the close, by the days on screen; a shorter history has none */
const AVERAGES: Record<number, readonly number[]> = { 30: [7], 90: [7, 30] };

interface CandleChartProps {
  regionCode: string;
  type: string;
  days: number;
  /** when the prices of the region were last collected: the last candle ends there */
  pricesAt: number | null;
  /** the AZ to draw, by its suffix */
  highlight: string | null;
}

/**
 * The price of a type in one AZ as a candle per day, from the history the line chart reads.
 * A day is a day of this browser's calendar, and the candles begin with the first whole day of
 * the period. Fewer than two candles say nothing: the reason stands in their place.
 */
export function CandleChart({ regionCode, type, days, pricesAt, highlight }: CandleChartProps) {
  const { t, resolvedTheme } = usePrefs();
  const path = seriesPath('price', regionCode, type, days);
  const resource = useResource<SeriesResponse>(path, { refreshMs: SERIES_REFRESH_MS });
  const entry = useMemo(() => resource.data?.series.find((series) => azSuffix(series.az, regionCode) === highlight) ?? null, [resource.data, regionCode, highlight]);

  const candles = useMemo<Candle[]>(() => {
    if (!entry) return [];
    // the same end as the line chart: the last value stays in effect until the collection that confirmed it
    let end = pricesAt ?? 0;
    for (const series of resource.data?.series ?? []) {
      const last = series.points[series.points.length - 1];
      if (last && last[0] > end) end = last[0];
    }
    if (end <= 0) return [];
    return dailyCandles(entry.points, { from: end - days * DAY_SEC, to: end, startOfDay: localStartOfDay });
  }, [entry, resource.data, pricesAt, days]);

  // the chart drops an average that is not shorter than the candles; the note names the lines that are drawn
  const averages = useMemo(() => (AVERAGES[days] ?? []).filter((period) => period < candles.length), [days, candles.length]);
  const colors = directionColors(resolvedTheme);
  const state = loadState(resource);

  let body: ReactNode = null;
  if (state === 'loading') {
    body = (
      <p className={styles.quiet} role="status">
        {t('status.loading')}
      </p>
    );
  } else if (state === 'failed' || state === 'notReady') {
    body = (
      <p className={styles.quiet} role="alert">
        {t('detail.loadFailed')}{' '}
        <button type="button" className={styles.retry} onClick={() => reloadResource(path)}>
          {t('error.retry')}
        </button>
      </p>
    );
  } else if (!entry || candles.length < 2) {
    body = <p className={styles.quiet}>{t('chart.candle.few')}</p>;
  } else {
    body = (
      <>
        <div className={styles.chart} data-chart="candle">
          <CandlestickChart<Candle>
            data={candles}
            x="t"
            open="open"
            high="high"
            low="low"
            close="close"
            ma={averages.length > 0 ? averages : undefined}
            // left alone, the chart joins candles when they are many for its width: a candle would be two days and an average twice its days
            maxCandles={candles.length}
            upColor={colors.up}
            downColor={colors.down}
            format={formatUsd}
            height={240}
            animate={false}
            ariaLabel={t('chart.candle.label', { az: entry.az, type, n: days })}
          />
        </div>
        <p className={styles.note}>
          {t('chart.candle.note', { az: entry.az })}
          {averages.length > 0 ? `. ${t('chart.candle.ma', { periods: averages.map((n) => t('detail.days', { n })).join(', ') })}` : null}
        </p>
      </>
    );
  }

  return (
    <section className={styles.history}>
      <h3 className={styles.sectionTitle}>{t('detail.priceHistory')}</h3>
      {body}
    </section>
  );
}
