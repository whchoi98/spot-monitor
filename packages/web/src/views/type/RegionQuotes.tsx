import { formatUsd, REGIONS, type RegionInfo, type RegionSnapshot } from '@spot-monitor/shared';
import { usePrefs } from '../../app/prefs.js';
import { routeLink } from '../../app/router.js';
import { reloadResource, type Resource } from '../../app/useResource.js';
import { ChangeText } from '../../components/ChangeText.js';
import { Panel } from '../../components/Panel.js';
import util from '../../styles/util.module.css';
import { changeOf, type ChangePeriod } from '../status/market.js';
import { periodLabel } from '../status/market/shared.js';
import { loadState, snapshotPath } from '../status/regionState.js';
import { summariesOf } from '../status/rows.js';
import { finite, scoreGap } from '../status/score.js';
import styles from './TypeView.module.css';

interface RegionQuotesProps {
  type: string;
  /** the snapshot of every region, by region code */
  snapshots: Record<string, Resource<RegionSnapshot>>;
  /** the code of the region on screen */
  current: string;
  period: ChangePeriod;
  /** the address of this screen on another region, by its short code */
  hrefOf(short: string): string;
}

interface RegionLineProps extends Omit<RegionQuotesProps, 'snapshots' | 'current'> {
  region: RegionInfo;
  resource: Resource<RegionSnapshot> | undefined;
  current: boolean;
}

function RegionLine({ region, resource, type, current, period, hrefOf }: RegionLineProps) {
  const { lang, t } = usePrefs();
  const snapshot = resource?.data ?? null;
  const summary = snapshot ? (summariesOf(snapshot).get(type) ?? null) : null;
  const state = loadState(resource);
  const gap = summary ? scoreGap(summary, t) : null;

  return (
    <tr data-region={region.short} aria-current={current ? 'true' : undefined}>
      <th scope="row">
        <a className={styles.regionLink} {...routeLink(hrefOf(region.short))}>
          <span className={styles.regionCode}>{region.short.toUpperCase()}</span> <span className={styles.regionName}>{region[lang]}</span>
        </a>
      </th>
      {summary ? (
        <>
          <td data-col="spot" title={finite(summary.minSpot) ? undefined : t('status.noPrice')}>
            {formatUsd(summary.minSpot)}
          </td>
          <td data-col="change">
            <ChangeText value={changeOf(summary, period)} />
          </td>
          <td data-col="score" title={gap ? `${gap.state}. ${gap.reason}` : finite(summary.score) ? undefined : t('status.noScore')}>
            {gap == null && finite(summary.score) ? summary.score : '-'}
          </td>
        </>
      ) : (
        <td colSpan={3} className={styles.words}>
          {snapshot ? (
            t('status.notOffered')
          ) : state === 'failed' ? (
            <>
              {t('error.loadFailed')}{' '}
              <button type="button" className={styles.retry} onClick={() => reloadResource(snapshotPath(region.code))}>
                {t('error.retry')}
              </button>
            </>
          ) : (
            t(state === 'notReady' ? 'status.notReady' : 'status.loading')
          )}
        </td>
      )}
    </tr>
  );
}

/** The type in every region: its lowest price, the change over the period on screen and its score. A name goes to that region. */
export function RegionQuotes({ type, snapshots, current, period, hrefOf }: RegionQuotesProps) {
  const { t } = usePrefs();
  return (
    <Panel title={t('compare.title')} meta={<span className={styles.metaWords}>{periodLabel(period, t)}</span>} level={3} flush data-panel="type-regions">
      <table className={styles.regions}>
        <caption className={util.visuallyHidden}>{t('compare.title')}</caption>
        <thead>
          <tr>
            <th scope="col">{t('tools.region')}</th>
            <th scope="col" title={t('note.spot')}>
              {t('col.spot')}
            </th>
            <th scope="col">{t(period === '7d' ? 'col.change7d' : 'col.change1d')}</th>
            <th scope="col">{t('col.score')}</th>
          </tr>
        </thead>
        <tbody>
          {REGIONS.map((region) => (
            <RegionLine
              key={region.code}
              region={region}
              resource={snapshots[region.code]}
              type={type}
              current={region.code === current}
              period={period}
              hrefOf={hrefOf}
            />
          ))}
        </tbody>
      </table>
    </Panel>
  );
}
