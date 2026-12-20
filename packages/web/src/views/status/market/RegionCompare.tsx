import { useMemo } from 'react';
import { REGIONS, type InstanceCatalog, type RegionInfo, type RegionSnapshot } from '@spot-monitor/shared';
import { usePrefs } from '../../../app/prefs.js';
import { routeLink } from '../../../app/router.js';
import { useNow } from '../../../app/time.js';
import { reloadResource, type Resource } from '../../../app/useResource.js';
import { ChangeText } from '../../../components/ChangeText.js';
import { Panel } from '../../../components/Panel.js';
import { ClockTime } from '../../../components/Time.js';
import util from '../../../styles/util.module.css';
import { breadth, quotesOf, spotIndex, type ChangePeriod } from '../market.js';
import { collectedAt, loadState, snapshotPath, STALE_AFTER_SEC } from '../regionState.js';
import styles from './market.module.css';
import { periodLabel } from './shared.js';

const COUNTS = ['up', 'flat', 'down'] as const;
const COUNT_LABEL = { up: 'pulse.up', flat: 'pulse.flat', down: 'pulse.down' } as const;

interface RegionCompareProps {
  /** the snapshot of every region, by region code */
  snapshots: Record<string, Resource<RegionSnapshot>>;
  catalog: InstanceCatalog;
  mode: 'general' | 'gpu';
  /** what the counts are measured over; the change of the index is always over 24 hours */
  period: ChangePeriod;
}

interface RegionRowProps extends Omit<RegionCompareProps, 'snapshots'> {
  region: RegionInfo;
  resource: Resource<RegionSnapshot> | undefined;
}

function RegionRow({ region, resource, catalog, mode, period }: RegionRowProps) {
  const { lang, t } = usePrefs();
  const now = useNow();
  const snapshot = resource?.data ?? null;
  const index = useMemo(() => (snapshot ? spotIndex(snapshot, catalog, mode === 'gpu' ? 'gpu' : 'all') : null), [snapshot, catalog, mode]);
  const counts = useMemo(() => (snapshot ? breadth(quotesOf(snapshot, catalog, mode, period)) : null), [snapshot, catalog, mode, period]);

  const state = loadState(resource);
  // the view of one region: the kind of instance and the period stay, the filters of the list do not
  const href = `/?region=${region.short}${mode === 'gpu' ? '&mode=gpu' : ''}${period === '7d' ? '&chg=7d' : ''}`;
  // without a single change the counts would all be 0, which reads as "nothing moved"
  const counted = counts != null && counts.upShare != null;
  const noCount = snapshot ? t('change.none') : undefined;

  return (
    <tr data-region={region.short}>
      <th scope="row" className={styles.compareRegion}>
        <a className={styles.compareLink} {...routeLink(href)}>
          <span className={styles.compareCode}>{region.short.toUpperCase()}</span> <span className={styles.compareName}>{region[lang]}</span>
        </a>
      </th>
      <td data-col="index" title={index && index.value == null ? t('index.none') : undefined}>
        {index?.value == null ? '-' : `${index.value.toFixed(1)}%`}
      </td>
      <td data-col="indexChange">{index ? <ChangeText value={index.change} unit="point" reason={index.value == null ? t('index.none') : undefined} /> : '-'}</td>
      {COUNTS.map((name) => (
        <td key={name} data-col={name} title={counted ? undefined : noCount}>
          {counted ? counts[name].toLocaleString(lang) : '-'}
        </td>
      ))}
      <td data-col="collected" className={styles.compareState}>
        {snapshot ? (
          <>
            <ClockTime at={collectedAt(snapshot)} />
            {/* said in words: the color only repeats it */}
            {now - collectedAt(snapshot) > STALE_AFTER_SEC ? <span className={styles.late}>{t('status.stale')}</span> : null}
          </>
        ) : state === 'failed' ? (
          <>
            <span className={styles.failed}>{t('error.loadFailed')}</span>{' '}
            <button type="button" className={styles.retry} onClick={() => reloadResource(snapshotPath(region.code))}>
              {t('error.retry')}
            </button>
          </>
        ) : (
          <span className={styles.words}>{t(state === 'notReady' ? 'status.notReady' : 'status.loading')}</span>
        )}
      </td>
    </tr>
  );
}

/**
 * The regions side by side: the Spot index of each with its change over 24 hours, how many types
 * rose, stayed and fell over the period on screen, and when the prices were collected.
 */
export function RegionCompare({ snapshots, catalog, mode, period }: RegionCompareProps) {
  const { t } = usePrefs();
  return (
    <Panel title={t('compare.title')} meta={<span className={styles.period}>{periodLabel(period, t)}</span>} flush data-panel="regions">
      <table className={styles.compare}>
        <caption className={util.visuallyHidden}>{t('compare.title')}</caption>
        <thead>
          <tr>
            <th scope="col" data-head="region">
              {t('tools.region')}
            </th>
            <th scope="col" data-head="index" title={t('index.note')}>
              {t(mode === 'gpu' ? 'index.nameGpu' : 'index.name')}
            </th>
            <th scope="col" data-head="indexChange">
              {t('index.change')}
            </th>
            {COUNTS.map((name) => (
              <th key={name} scope="col" data-head={name}>
                {t(COUNT_LABEL[name])}
              </th>
            ))}
            <th scope="col" data-head="collected">
              {t('statusbar.prices')}
            </th>
          </tr>
        </thead>
        <tbody>
          {REGIONS.map((region) => (
            <RegionRow key={region.code} region={region} resource={snapshots[region.code]} catalog={catalog} mode={mode} period={period} />
          ))}
        </tbody>
      </table>
    </Panel>
  );
}
