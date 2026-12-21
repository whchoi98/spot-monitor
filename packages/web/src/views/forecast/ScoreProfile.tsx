import { useMemo } from 'react';
import type { Lang } from '@spot-monitor/shared';
import { Heatmap } from 'ztd-charts';
import { usePrefs } from '../../app/prefs.js';
import styles from './ForecastView.module.css';
import { profileRows } from './rows.js';

const HEIGHT = 240;
/** 2024-01-01 was a Monday: the names of the days start there, as the cells do. */
const MONDAY = Date.UTC(2024, 0, 1);

function dayNames(lang: Lang): string[] {
  const format = new Intl.DateTimeFormat(lang, { weekday: 'short', timeZone: 'UTC' });
  return Array.from({ length: 7 }, (_, day) => format.format(new Date(MONDAY + day * 86_400_000)));
}

/** How many full hours the time zone of the browser is ahead of UTC. */
const zoneOffsetHours = (): number => Math.round(-new Date().getTimezoneOffset() / 60);

interface ScoreProfileProps {
  /** the average score by weekday and hour in UTC, Monday 00:00 first */
  cells: ReadonlyArray<number | null>;
  /** the days of history the averages are from */
  days: number;
}

/** The week of a placement score: its average at each hour of each weekday, in the time zone of the browser. */
export function ScoreProfile({ cells, days }: ScoreProfileProps) {
  const { lang, t } = usePrefs();
  const rows = useMemo(() => profileRows(cells, zoneOffsetHours(), dayNames(lang)), [cells, lang]);
  if (rows.length === 0) return null;
  const title = t('forecast.profile', { days });
  return (
    <figure className={styles.profile} data-profile="">
      <figcaption className={styles.caption}>
        {title}. {t('forecast.profile.zone')}
      </figcaption>
      <Heatmap data={rows} x="x" y="y" value="value" showValues={false} height={HEIGHT} animate={false} ariaLabel={title} />
    </figure>
  );
}
