import { useMemo, useState } from 'react';
import { formatUsd, sizeRank, type InstanceCatalog, type InstanceSpec, type RegionSnapshot } from '@spot-monitor/shared';
import { usePrefs } from '../../app/prefs.js';
import { routeLink } from '../../app/router.js';
import { useWatchlist } from '../../app/watchlist.js';
import { ChangeText } from '../../components/ChangeText.js';
import { Segmented } from '../../components/Segmented.js';
import { changeOf, type ChangePeriod } from '../status/market.js';
import { summariesOf } from '../status/rows.js';
import styles from './TypeView.module.css';

type Tab = 'watch' | 'family';

const byName = new Intl.Collator('en', { numeric: true });

interface WatchRailProps {
  /** the type on screen */
  spec: InstanceSpec;
  catalog: InstanceCatalog;
  /** the region on screen: each line carries its lowest price there; null while it loads */
  snapshot: RegionSnapshot | null;
  period: ChangePeriod;
  /** the address of the screen of another type */
  hrefOf(type: string): string;
}

/**
 * The way from one type to the next without the status screen in between: the watched types, or
 * the sizes of the family of the type on screen. It starts on the watchlist when there is one.
 */
export function WatchRail({ spec, catalog, snapshot, period, hrefOf }: WatchRailProps) {
  const { t } = usePrefs();
  const { types: watched } = useWatchlist();
  const [tab, setTab] = useState<Tab>(() => (watched.length > 0 ? 'watch' : 'family'));

  const family = useMemo(
    () =>
      Object.values(catalog.specs)
        .filter((other) => other.family === spec.family)
        .sort((a, b) => sizeRank(a.size) - sizeRank(b.size) || byName.compare(a.type, b.type))
        .map((other) => other.type),
    [catalog, spec.family],
  );
  const listed = tab === 'watch' ? [...watched].sort(byName.compare) : family;
  const summaries = snapshot ? summariesOf(snapshot) : null;

  return (
    <nav className={styles.rail} aria-label={t('rail.label')} data-rail="">
      <div className={styles.railHead}>
        <Segmented<Tab>
          legend={t('rail.pick')}
          name="rail"
          value={tab}
          options={[
            { value: 'watch', label: t('rail.watch') },
            { value: 'family', label: t('rail.family') },
          ]}
          onChange={setTab}
        />
      </div>
      {listed.length === 0 ? (
        <p className={styles.railEmpty}>{t('rail.empty')}</p>
      ) : (
        <ol className={styles.railList}>
          {listed.map((type) => {
            const summary = summaries?.get(type) ?? null;
            return (
              <li key={type} data-type={type}>
                <a className={styles.railLink} aria-current={type === spec.type ? 'true' : undefined} {...routeLink(hrefOf(type))}>
                  <span className={styles.railName}>{type}</span>
                  {/* a type the region does not offer has no price there */}
                  <span className={styles.railPrice} title={summary || !summaries ? undefined : t('status.notOffered')}>
                    {summary ? formatUsd(summary.minSpot) : '-'}
                  </span>
                  <span className={styles.railChange}>
                    <ChangeText value={summary ? changeOf(summary, period) : null} reason={summary || !summaries ? undefined : t('status.notOffered')} />
                  </span>
                </a>
              </li>
            );
          })}
        </ol>
      )}
    </nav>
  );
}
