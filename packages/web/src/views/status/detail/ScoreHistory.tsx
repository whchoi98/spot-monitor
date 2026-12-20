import type { RegionSummary } from '@spot-monitor/shared';
import { usePrefs } from '../../../app/prefs.js';
import { basisRange, scoreGap } from '../score.js';
import styles from './detail.module.css';
import { HistoryChart, seriesPath } from './HistoryChart.js';

interface ScoreHistoryProps {
  regionCode: string;
  type: string;
  days: number;
  /** the score request that covers the type; null when none does */
  configId: string | null;
  summary: RegionSummary;
  /** when the scores of the region were last collected */
  scoresAt: number | null;
  highlight: string | null;
}

/**
 * The placement score of a type in every AZ over the chosen period, with what the score was asked for.
 * A type whose score is not collected gets the reason in words and no request.
 */
export function ScoreHistory({ regionCode, type, days, configId, summary, scoresAt, highlight }: ScoreHistoryProps) {
  const { t } = usePrefs();
  const gap = scoreGap(summary, t);
  const range = summary.scoreKind === 'family' ? basisRange(summary.scoreBasis) : null;
  return (
    <HistoryChart
      kind="score"
      title="detail.scoreHistory"
      path={gap == null && configId != null ? seriesPath('score', regionCode, configId, days) : null}
      regionCode={regionCode}
      days={days}
      collectedAt={scoresAt}
      highlight={highlight}
      label={t('detail.scoreChartLabel', { region: regionCode, type, n: days })}
      syncId={`detail:${regionCode}:${type}`}
    >
      {gap ? (
        <p className={styles.quiet}>
          <span className={styles.state}>{gap.state}</span> {gap.reason}
        </p>
      ) : (
        <p className={styles.note}>{range ? t('status.familyScore', range) : t('detail.typeScore')}</p>
      )}
    </HistoryChart>
  );
}
