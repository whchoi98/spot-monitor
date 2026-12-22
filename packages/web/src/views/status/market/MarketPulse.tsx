import { useMemo } from 'react';
import { usePrefs } from '../../../app/prefs.js';
import { Panel } from '../../../components/Panel.js';
import { breadth } from '../market.js';
import styles from './market.module.css';
import { periodLabel, reasonOf, type MarketPanelProps } from './shared.js';

const PARTS = ['up', 'flat', 'down'] as const;
const PART_LABEL = { up: 'pulse.up', flat: 'pulse.flat', down: 'pulse.down' } as const;

/**
 * How the prices of a region moved, at a glance: the share of the types that rose, one bar split
 * into rose, unchanged and fell, and the three counts. Types without a change stay out of all three.
 */
export function MarketPulse({ quotes, period, pending }: MarketPanelProps) {
  const { lang, t } = usePrefs();
  const reason = reasonOf(quotes, pending, t);
  const counts = useMemo(() => (quotes ? breadth(quotes) : null), [quotes]);
  const known = counts ? counts.up + counts.flat + counts.down : 0;

  return (
    <Panel title={t('pulse.title')} meta={<span className={styles.period}>{periodLabel(period, t)}</span>} data-panel="pulse">
      {reason != null || !counts || counts.upShare == null ? (
        <p className={quotes ? styles.message : `${styles.message} ${styles.waitPulse}`}>{reason}</p>
      ) : (
        <div className={styles.pulse}>
          <p className={styles.share}>
            <span className={styles.shareLabel}>{t('pulse.share')}</span>
            <span className={styles.shareValue} data-share="">
              {counts.upShare}%
            </span>
          </p>
          {/* the counts under the bar say the same in numbers */}
          <div className={styles.dist} aria-hidden="true">
            {PARTS.map((part) => (counts[part] > 0 ? <span key={part} className={styles.seg} data-seg={part} style={{ width: `${(counts[part] / known) * 100}%` }} /> : null))}
          </div>
          <ul className={styles.counts}>
            {PARTS.map((part) => (
              <li key={part} className={styles.count} data-count={part}>
                <span>{t(PART_LABEL[part])}</span> <span className={styles.countValue}>{counts[part].toLocaleString(lang)}</span>
              </li>
            ))}
          </ul>
          {counts.none > 0 ? (
            <p className={styles.unknown} data-count="none">
              {t('pulse.unknown', { n: counts.none })}
            </p>
          ) : null}
        </div>
      )}
    </Panel>
  );
}
