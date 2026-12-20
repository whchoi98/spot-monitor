import { useMemo, useState } from 'react';
import { formatUsd, isGpuType, sizeRank, type InstanceCatalog, type InstanceSpec, type RegionSnapshot } from '@spot-monitor/shared';
import { usePrefs } from '../../app/prefs.js';
import { routeLink } from '../../app/router.js';
import { useWatchlist } from '../../app/watchlist.js';
import { ChangeText } from '../../components/ChangeText.js';
import { Segmented } from '../../components/Segmented.js';
import { changeOf, type ChangePeriod } from '../status/market.js';
import { summariesOf } from '../status/rows.js';
import styles from './TypeView.module.css';

type Tab = 'watch' | 'family' | 'alt';

const byName = new Intl.Collator('en', { numeric: true });

/**
 * The types that can stand in for one in a region: the same vCPU and memory, the same kind (a GPU
 * type for a GPU type) and an architecture in common, offered by the region. The cheapest first;
 * one without a price now comes last. Nothing before the region has answered.
 */
export function alternativesOf(spec: InstanceSpec, catalog: InstanceCatalog, snapshot: RegionSnapshot | null): string[] {
  if (!snapshot) return [];
  const summaries = summariesOf(snapshot);
  const gpu = isGpuType(spec);
  return Object.values(catalog.specs)
    .filter(
      (other) =>
        other.type !== spec.type &&
        other.vcpu === spec.vcpu &&
        other.memMiB === spec.memMiB &&
        isGpuType(other) === gpu &&
        other.arch.some((arch) => spec.arch.includes(arch)) &&
        summaries.has(other.type),
    )
    .map((other) => ({ type: other.type, price: summaries.get(other.type)?.minSpot ?? Number.POSITIVE_INFINITY }))
    .sort((a, b) => (a.price === b.price ? 0 : a.price - b.price) || byName.compare(a.type, b.type))
    .map((other) => other.type);
}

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
 * The way from one type to the next without the status screen in between: the watched types, the
 * sizes of the family of the type on screen, or the types that can stand in for it in the region
 * on screen. It starts on the watchlist when there is one.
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
  const alternatives = useMemo(() => alternativesOf(spec, catalog, snapshot), [spec, catalog, snapshot]);
  const listed = tab === 'watch' ? [...watched].sort(byName.compare) : tab === 'alt' ? alternatives : family;
  const summaries = snapshot ? summariesOf(snapshot) : null;
  // an empty list says why; the alternatives say nothing before the region has answered
  const empty = tab === 'watch' ? t('rail.empty') : tab === 'alt' && snapshot ? t('rail.altEmpty') : null;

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
            { value: 'alt', label: t('rail.alt') },
          ]}
          onChange={setTab}
        />
      </div>
      {listed.length === 0 ? (
        empty ? (
          <p className={styles.railEmpty}>{empty}</p>
        ) : null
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
