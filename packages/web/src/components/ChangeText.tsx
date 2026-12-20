import { usePrefs } from '../app/prefs.js';
import styles from './ChangeText.module.css';
import { TriangleIcon } from './icons.js';

/** A change of a price in percent, or of an index (itself a percentage) in percentage points. */
export type ChangeUnit = 'pct' | 'point';
export type Direction = 'up' | 'down' | 'flat' | 'none';

const DIGITS: Record<ChangeUnit, number> = { pct: 2, point: 1 };
const SUFFIX: Record<ChangeUnit, string> = { pct: '%', point: '%p' };

const known = (value: number | null | undefined): value is number => value != null && Number.isFinite(value);

/** The direction of the value as it is written: a change that rounds to nothing is "flat". */
export function directionOf(value: number | null | undefined, unit: ChangeUnit = 'pct'): Direction {
  if (!known(value)) return 'none';
  const shown = Number(value.toFixed(DIGITS[unit]));
  return shown > 0 ? 'up' : shown < 0 ? 'down' : 'flat';
}

/**
 * '+1.23%', '−0.45%' (a real minus sign), '0.00%'; '+2.5%p' for points. A missing change is '-',
 * which no number looks like because every number has digits.
 */
export function changeLabel(value: number | null | undefined, unit: ChangeUnit): string {
  if (!known(value)) return '-';
  const dir = directionOf(value, unit);
  const sign = dir === 'up' ? '+' : dir === 'down' ? '\u2212' : '';
  return `${sign}${Math.abs(value).toFixed(DIGITS[unit])}${SUFFIX[unit]}`;
}

interface ChangeTextProps {
  value: number | null | undefined;
  unit?: ChangeUnit;
  /** why there is no value, when the usual reason (no earlier price) is not it */
  reason?: string;
}

/** A change with its direction: color, sign and triangle say the same thing three ways. */
export function ChangeText({ value, unit = 'pct', reason }: ChangeTextProps) {
  const { t } = usePrefs();
  const dir = directionOf(value, unit);
  return (
    <span className={styles.change} data-dir={dir} title={dir === 'none' ? (reason ?? t('change.none')) : undefined}>
      {(dir === 'up' || dir === 'down') && <TriangleIcon dir={dir} />}
      {changeLabel(value, unit)}
    </span>
  );
}
