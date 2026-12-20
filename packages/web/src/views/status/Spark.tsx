import { useMemo } from 'react';
import { Sparkline } from 'ztd-charts';
import { directionColors } from '../../app/chartTheme.js';
import { usePrefs } from '../../app/prefs.js';
import util from '../../styles/util.module.css';
import styles from './Spark.module.css';

// the size of the drawing in px; Spark.module.css gives its box the same
const WIDTH = 96;
const HEIGHT = 24;

interface SparkProps {
  /** values at even steps of time, the oldest first; a step without a value keeps its place */
  values: ReadonlyArray<number | null> | undefined;
  /** what the line says, in words: read aloud in place of the drawing */
  label: string;
}

/**
 * A small line of how a value went, colored by the direction from its first value to its last.
 * The drawing is for the eye only: it takes no focus, and a screen reader gets the label.
 */
export function Spark({ values, label }: SparkProps) {
  const { resolvedTheme, t } = usePrefs();
  const points = useMemo(() => (values ?? []).map((v, i) => ({ i, v: v != null && Number.isFinite(v) ? v : null })), [values]);
  const known = useMemo(() => points.flatMap((p) => (p.v == null ? [] : [p.v])), [points]);
  const first = known[0];
  const last = known[known.length - 1];
  const dir = first === undefined || last === undefined || known.length < 2 ? 'none' : last > first ? 'up' : last < first ? 'down' : 'flat';
  const color = dir === 'none' ? null : directionColors(resolvedTheme)[dir];
  const theme = useMemo(() => (color ? { accent: color } : undefined), [color]);

  if (dir === 'none' || !theme) {
    // a line needs two values
    return (
      <span data-spark="none" title={t('trend.none')}>
        -
      </span>
    );
  }
  return (
    <div className={styles.spark} data-spark={dir}>
      <div className={styles.drawing} inert>
        <Sparkline
          data={points}
          x="i"
          y="v"
          width={WIDTH}
          height={HEIGHT}
          variant="line"
          mark="none"
          showValue={false}
          tooltip={false}
          animate={false}
          theme={theme}
          ariaLabel={label}
        />
      </div>
      <span className={util.visuallyHidden}>{label}</span>
    </div>
  );
}
