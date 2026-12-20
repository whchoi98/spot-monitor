import { usePrefs } from '../app/prefs.js';
import util from '../styles/util.module.css';
import styles from './RangeGauge.module.css';

interface RangeGaugeProps {
  label: string;
  low: number | null;
  high: number | null;
  value: number | null;
  format(value: number): string;
}

const finite = (value: number | null): value is number => value != null && Number.isFinite(value);

/**
 * Where a value stands between the lowest and the highest of a period. Without a range (no
 * history, or a price that never changed) it shows a dash: a marker in the middle would be a guess.
 */
export function RangeGauge({ label, low, high, value, format }: RangeGaugeProps) {
  const { t } = usePrefs();
  const ranged = finite(low) && finite(high) && finite(value) && high > low;
  const pos = ranged ? Math.round(Math.min(1, Math.max(0, (value - low) / (high - low))) * 100) : 0;
  return (
    <div className={styles.gauge}>
      <span className={styles.label}>{label}</span>
      {ranged ? (
        <span className={styles.scale}>
          <span className={util.visuallyHidden}>{t('detail.rangeLow')} </span>
          <span className={styles.end} data-end="low">
            {format(low)}
          </span>
          <span className={styles.track} aria-hidden="true">
            <span className={styles.marker} data-pos={pos} style={{ left: `${pos}%` }} />
          </span>
          <span className={util.visuallyHidden}>{t('detail.rangeHigh')} </span>
          <span className={styles.end} data-end="high">
            {format(high)}
          </span>
        </span>
      ) : (
        <span className={styles.empty} data-empty="" title={t('range.none')}>
          -
        </span>
      )}
    </div>
  );
}
