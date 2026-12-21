import type { ForecastAccuracy } from '@spot-monitor/shared';
import { usePrefs } from '../../app/prefs.js';
import styles from './ForecastView.module.css';

/** Whose samples a row shows when the series has too few of its own. */
export type AccuracyGroup = 'gpu' | 'general' | 'score';

interface AccuracyBlockProps {
  kind: 'price' | 'score';
  rows: readonly ForecastAccuracy[];
  group: AccuracyGroup;
}

/**
 * How far the earlier forecasts were from what happened, by horizon: the model beside the two
 * simple forecasts it has to beat, how often the value fell inside the range, and the samples.
 */
export function AccuracyBlock({ kind, rows, group }: AccuracyBlockProps) {
  const { lang, t } = usePrefs();
  const title = t(kind === 'price' ? 'forecast.accuracy.price' : 'forecast.accuracy.score');
  const shown = rows.filter((row) => row.n > 0);
  const pct = (value: number): string => `${value.toLocaleString(lang, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`;

  return (
    <section className={styles.block} data-accuracy={kind}>
      <h3 className={styles.blockTitle}>{title}</h3>
      {shown.length === 0 ? (
        <p className={styles.quiet}>{t('forecast.accuracy.none')}</p>
      ) : (
        <>
          <div className={styles.scroller}>
            <table className={styles.table} aria-label={title}>
              <thead>
                <tr>
                  <th scope="col">{t('forecast.accuracy.horizon')}</th>
                  <th scope="col">{t('forecast.accuracy.model')}</th>
                  <th scope="col">{t('forecast.accuracy.prev')}</th>
                  <th scope="col">{t('forecast.accuracy.avg7')}</th>
                  <th scope="col">{t('forecast.accuracy.hit')}</th>
                  <th scope="col">{t('forecast.accuracy.n')}</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((row) => (
                  <tr key={row.horizon} data-horizon={row.horizon}>
                    <th scope="row">{t(`forecast.horizon.${row.horizon}`)}</th>
                    <td>{pct(row.mape)}</td>
                    <td>{pct(row.mapePrev)}</td>
                    <td>{pct(row.mapeAvg7)}</td>
                    <td>{pct(row.hitRate * 100)}</td>
                    <td>{row.n.toLocaleString(lang)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className={styles.note}>{t('forecast.accuracy.note')}</p>
          {shown.some((row) => row.scope === 'group') ? (
            <p className={styles.note} data-scope-note="">
              {t(`forecast.accuracy.group.${group}`)}
            </p>
          ) : null}
          {shown
            .filter((row) => row.backtestN > 0)
            .map((row) => (
              <p key={row.horizon} className={styles.note} data-backtest="">
                {t('forecast.accuracy.backtest', { horizon: t(`forecast.horizon.${row.horizon}`), n: row.backtestN.toLocaleString(lang) })}
              </p>
            ))}
        </>
      )}
    </section>
  );
}
