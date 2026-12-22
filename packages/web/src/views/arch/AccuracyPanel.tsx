import type { ForecastSummary } from '@spot-monitor/shared';
import { usePrefs } from '../../app/prefs.js';
import { routeLink } from '../../app/router.js';
import { Panel } from '../../components/Panel.js';
import type { LoadState } from '../status/regionState.js';
import { accuracyGroups } from './accuracy.js';
import styles from './ArchView.module.css';
import { EXAMPLE_REGION, EXAMPLE_TYPE, exampleRegionName } from './example.js';
import { useArchText } from './useArchText.js';

interface AccuracyPanelProps {
  summary: ForecastSummary | null;
  /** how the request for it stands */
  state: LoadState;
  onRetry(): void;
}

/** How far the forecast values of the example were off, beside the two simple forecasts a model has to beat. */
export function AccuracyPanel({ summary, state, onRetry }: AccuracyPanelProps) {
  const { lang } = usePrefs();
  const t = useArchText();
  const groups = accuracyGroups(summary);
  const percent = (value: number): string => `${value.toLocaleString(lang, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`;

  return (
    <Panel title={t('arch.accuracy.title')} data-panel="accuracy">
      <div className={styles.stack}>
        {state === 'loading' ? (
          <p className={`${styles.note} ${styles.wait}`}>{t('status.loading')}</p>
        ) : state !== 'ready' ? (
          // the site answers without a forecast when there is none: any error is a failure
          <p className={styles.note} role="status">
            {t('error.loadFailed')}{' '}
            <button type="button" className={styles.retry} onClick={onRetry}>
              {t('error.retry')}
            </button>
          </p>
        ) : groups.length === 0 ? (
          <p className={styles.note}>{t('arch.accuracy.none')}</p>
        ) : (
          <>
            <p className={styles.note}>{t('arch.accuracy.lead', { region: exampleRegionName(lang), type: EXAMPLE_TYPE })}</p>
            <div className={styles.groups}>
              {groups.map((group) => (
                <section key={`${group.kind}-${group.horizon}`} className={styles.group} data-group={`${group.kind}-${group.horizon}`} data-verdict={group.verdict}>
                  <h3 className={styles.groupTitle}>{t(`arch.accuracy.${group.kind}`, { horizon: t(`arch.horizon.${group.horizon}`) })}</h3>
                  <dl className={styles.bars}>
                    {group.bars.map((bar) => (
                      <div key={bar.id} className={styles.bar} data-bar={bar.id}>
                        <dt>{t(`arch.accuracy.${bar.id}`)}</dt>
                        <dd>
                          {percent(bar.pct)}
                          <span className={styles.barFill} style={{ width: `${(bar.share * 100).toFixed(1)}%` }} />
                        </dd>
                      </div>
                    ))}
                  </dl>
                  <p className={styles.verdict}>{t(`arch.accuracy.${group.verdict}`)}</p>
                  <p className={styles.small}>
                    {t('arch.accuracy.n', { n: group.n.toLocaleString(lang) })}
                    {group.backtestN > 0 ? `. ${t('arch.accuracy.backtest', { n: group.backtestN.toLocaleString(lang) })}` : ''}
                    {group.scope === 'group' ? `. ${t('arch.accuracy.group')}` : ''}
                  </p>
                </section>
              ))}
            </div>
          </>
        )}
        <p className={styles.note}>
          <a {...routeLink(`/forecast?${new URLSearchParams({ region: EXAMPLE_REGION, type: EXAMPLE_TYPE }).toString()}`)}>{t('arch.accuracy.more')}</a>
        </p>
      </div>
    </Panel>
  );
}
