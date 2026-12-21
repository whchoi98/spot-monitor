import type { RegionSummary } from '@spot-monitor/shared';
import { usePrefs } from '../../../app/prefs.js';
import { Time } from '../../../components/Time.js';
import { basisRange, finite, scoreGap } from '../score.js';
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
}

/**
 * The placement score of a type in its region over the chosen period, as one line, with what the
 * score was asked for and how old it is. A type whose score is not collected gets the reason in
 * words and no request.
 */
export function ScoreHistory({ regionCode, type, days, configId, summary, scoresAt }: ScoreHistoryProps) {
  const { t } = usePrefs();
  const gap = scoreGap(summary, t);
  const range = summary.scoreKind === 'family' ? basisRange(summary.scoreBasis) : null;
  const lineName = t('detail.regionScore');
  return (
    <HistoryChart
      kind="score"
      title="detail.scoreHistory"
      path={gap == null && configId != null ? seriesPath('score', regionCode, configId, days) : null}
      regionCode={regionCode}
      days={days}
      collectedAt={scoresAt}
      // the only line of the chart: without this it would be drawn as a line that is not the chosen one
      highlight={lineName}
      lineName={lineName}
      label={t('detail.scoreChartLabel', { region: regionCode, type, n: days })}
      syncId={`detail:${regionCode}:${type}`}
    >
      {gap ? (
        <p className={styles.quiet}>
          <span className={styles.state}>{gap.state}</span> {gap.reason}
        </p>
      ) : (
        <p className={styles.note}>
          {range ? t('status.familyScore', range) : t('detail.typeScore')}
          {/* one failed request leaves a score older than the collection of the region */}
          {finite(summary.score) && summary.scoreAt != null ? (
            <>
              {', '}
              <span data-score-at="">
                {t('detail.scoreCollectedAt')} <Time at={summary.scoreAt} />
              </span>
            </>
          ) : null}
        </p>
      )}
    </HistoryChart>
  );
}
