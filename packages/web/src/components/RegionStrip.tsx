import { useMemo } from 'react';
import { REGIONS, type InstanceCatalog, type RegionInfo, type RegionSnapshot } from '@spot-monitor/shared';
import { usePrefs } from '../app/prefs.js';
import { routeLink, useRoute } from '../app/router.js';
import { useNow } from '../app/time.js';
import { useMediaQuery } from '../app/useMediaQuery.js';
import { useResource } from '../app/useResource.js';
import { COMPACT_QUERY, parseFilters, shownRegion } from '../views/status/filters.js';
import { spotIndex, type SpotIndex } from '../views/status/market.js';
import {
  CATALOG_PATH,
  CATALOG_REFRESH_MS,
  collectedAt,
  loadState,
  SNAPSHOT_REFRESH_MS,
  snapshotPath,
  STALE_AFTER_SEC,
} from '../views/status/regionState.js';
import { ChangeText } from './ChangeText.js';
import styles from './RegionStrip.module.css';

/** The index of all types reads no catalog: it needs none to tell the types apart. */
const NO_CATALOG: InstanceCatalog = { builtAt: 0, specs: {}, regions: {} };

interface IndexFigureProps {
  scope: 'all' | 'gpu';
  index: SpotIndex;
  label?: string;
}

/** An index and its change over 24 hours. An index nothing could be worked out for is '-', never 0. */
function IndexFigure({ scope, index, label }: IndexFigureProps) {
  const { t } = usePrefs();
  const reason = index.value == null ? t('index.none') : undefined;
  return (
    <span className={scope === 'all' ? styles.lead : styles.second} data-index={scope}>
      {label ? <span className={styles.label}>{label}</span> : null}
      <span className={styles.value} data-value="" title={reason}>
        {index.value == null ? '-' : `${index.value.toFixed(1)}%`}
      </span>
      <ChangeText value={index.change} unit="point" reason={reason} />
    </span>
  );
}

interface RegionCellProps {
  region: RegionInfo;
  catalog: InstanceCatalog | null;
  /** the status screen is showing this region */
  current: boolean;
}

function RegionCell({ region, catalog, current }: RegionCellProps) {
  const { lang, t } = usePrefs();
  const { query } = useRoute();
  const now = useNow();
  const resource = useResource<RegionSnapshot>(snapshotPath(region.code), { refreshMs: SNAPSHOT_REFRESH_MS });
  const snapshot = resource.data;
  const all = useMemo(() => (snapshot ? spotIndex(snapshot, NO_CATALOG, 'all') : null), [snapshot]);
  const gpu = useMemo(() => (snapshot && catalog ? spotIndex(snapshot, catalog, 'gpu') : null), [snapshot, catalog]);

  const state = loadState(resource);
  const late = snapshot != null && now - collectedAt(snapshot) > STALE_AFTER_SEC;
  // the link keeps the kind of instance on screen and drops the filters, which belong to one region's list
  const href = `/?region=${region.short}${query.get('mode') === 'gpu' ? '&mode=gpu' : ''}`;

  return (
    <a className={styles.cell} data-region={region.short} aria-current={current ? 'true' : undefined} title={t('index.note')} {...routeLink(href)}>
      <span className={styles.head}>
        <span className={styles.code}>{region.short.toUpperCase()}</span>
        <span className={styles.name}>{region[lang]}</span>
        {/* said in words: the color only repeats it */}
        {late ? <span className={styles.late}>{t('status.stale')}</span> : null}
      </span>
      <span className={styles.figures}>
        {all ? (
          <>
            <IndexFigure scope="all" index={all} />
            {gpu ? <IndexFigure scope="gpu" index={gpu} label={t('filter.mode.gpu')} /> : null}
          </>
        ) : (
          <>
            <span className={styles.lead} data-index="all">
              <span className={styles.value} data-value="">
                -
              </span>
            </span>
            <span className={styles.state}>
              {t(state === 'failed' ? 'error.loadFailed' : state === 'notReady' ? 'status.notReady' : 'status.loading')}
            </span>
          </>
        )}
      </span>
    </a>
  );
}

/**
 * The price level of each region at a glance, on every screen: the Spot index of all types and of
 * the GPU types with their change over 24 hours. A cell opens the status of its region.
 */
export function RegionStrip() {
  const { t } = usePrefs();
  const { path, query } = useRoute();
  const compact = useMediaQuery(COMPACT_QUERY);
  const catalog = useResource<InstanceCatalog>(CATALOG_PATH, { refreshMs: CATALOG_REFRESH_MS });
  // the comparison shows every region, so it marks none
  const onScreen = path === '/' ? shownRegion(parseFilters(query).region, compact) : null;
  return (
    <nav className={styles.strip} aria-label={t('strip.label')} data-strip="">
      <div className={styles.inner}>
        {REGIONS.map((region) => (
          <RegionCell key={region.code} region={region} catalog={catalog.data} current={region.short === onScreen} />
        ))}
      </div>
    </nav>
  );
}
