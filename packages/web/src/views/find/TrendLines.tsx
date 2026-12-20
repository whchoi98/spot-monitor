import { useMemo } from 'react';
import { LineChart } from 'ztd-charts';
import { formatUsd, trendTimes } from '@spot-monitor/shared';
import { usePrefs } from '../../app/prefs.js';
import { Panel } from '../../components/Panel.js';
import type { Candidate } from './finder.js';
import styles from './FindView.module.css';
import { candidateName } from './labels.js';

const HEIGHT = 320;

interface TrendRow {
  name: string;
  /** ms */
  t: number;
  v: number;
}

export interface TrendLinesProps {
  /** the candidates to draw, in the order of their lines */
  candidates: Candidate[];
  /** where they come from: the selection, or the top of the list */
  source: 'selected' | 'top';
  /** when the newest prices on screen were collected, epoch seconds: the lines end there */
  end: number | null;
}

/**
 * The lowest price of a few candidates over the last 7 days, read from the snapshots: one value
 * every six hours. It asks the API for nothing.
 */
export function TrendLines({ candidates, source, end }: TrendLinesProps) {
  const { t } = usePrefs();
  const { rows, lines } = useMemo(() => {
    const rows: TrendRow[] = [];
    let lines = 0;
    if (end == null) return { rows, lines };
    const times = trendTimes(end);
    for (const candidate of candidates) {
      const trend = candidate.summary.trend ?? [];
      // the values end at the last time, however many there are
      const shift = times.length - trend.length;
      const name = candidateName(candidate);
      const before = rows.length;
      trend.forEach((value, i) => {
        const at = times[i + shift];
        if (at != null && value != null && Number.isFinite(value)) rows.push({ name, t: at * 1000, v: value });
      });
      // a line needs two values
      if (rows.length - before < 2) rows.length = before;
      else lines += 1;
    }
    return { rows, lines };
  }, [candidates, end]);

  const from = source === 'selected' ? t('find.trend.selected') : t('find.trend.top', { n: candidates.length });

  return (
    <Panel title={t('find.trend.title')} meta={candidates.length > 0 ? from : undefined} data-panel="trend">
      {lines === 0 ? (
        <p className={styles.quiet}>{t('trend.none')}</p>
      ) : (
        <div className={styles.chart} data-chart="trend">
          <LineChart<TrendRow>
            data={rows}
            x="t"
            y="v"
            series="name"
            xType="date"
            colorMode="categorical"
            format={formatUsd}
            yLabel={t('detail.usdPerHour')}
            height={HEIGHT}
            animate={false}
            ariaLabel={t('find.trend.label', { n: lines })}
          />
        </div>
      )}
    </Panel>
  );
}
