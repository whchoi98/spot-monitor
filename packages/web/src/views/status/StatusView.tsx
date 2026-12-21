import { useEffect, useMemo, useRef, useState } from 'react';
import { isGpuType, REGIONS, type InstanceCatalog, type MessageKey, type RegionSnapshot } from '@spot-monitor/shared';
import { usePrefs } from '../../app/prefs.js';
import { useRoute } from '../../app/router.js';
import { useMediaQuery } from '../../app/useMediaQuery.js';
import { reloadResource, useResource } from '../../app/useResource.js';
import { useWatchlist } from '../../app/watchlist.js';
import { FilterBar } from './FilterBar.js';
import { ALL_REGIONS, COMPACT_QUERY, parseFilters, regionCodes, shownRegion, type Filters } from './filters.js';
import { quotesOf } from './market.js';
import { GroupBars } from './market/GroupBars.js';
import { MarketPulse } from './market/MarketPulse.js';
import { Movers } from './market/Movers.js';
import { RegionCompare } from './market/RegionCompare.js';
import { ScoreGrid } from './market/ScoreGrid.js';
import { CATALOG_PATH, CATALOG_REFRESH_MS, loadState, waitingFor, WAIT_MESSAGE } from './regionState.js';
import { buildRows, hasScores, sortRows } from './rows.js';
import { StatusTable } from './StatusTable.js';
import { useSnapshots } from './useSnapshots.js';
import styles from './StatusView.module.css';
import { ToolsRow } from './ToolsRow.js';
import { TypeView } from '../type/TypeView.js';

type Note = [label: MessageKey, note: MessageKey];

/** The notes under the table, in the order of its columns: only what is on screen is explained. */
function notesOf(period: Filters['chg'], compared: boolean): Note[] {
  const change: Note = [period === '7d' ? 'col.change7d' : 'col.change1d', 'note.change'];
  // side by side, a region keeps its price, its change and its score
  if (compared) return [['col.spot', 'note.spot'], change, ['col.score', 'note.score'], ['index.name', 'index.note']];
  return [
    ['col.spot', 'note.spot'],
    change,
    ['col.trend', 'note.trend'],
    ['col.savings', 'note.savings'],
    ['col.score', 'note.score'],
    ['col.interruption', 'note.interruption'],
    ['index.name', 'index.note'],
  ];
}

const byName = new Intl.Collator('en', { numeric: true });

/**
 * The status screen, all of it read from the address: what to look at, the market panels of the
 * region on screen (or the regions side by side), the filters and the table of instance types.
 */
export function StatusView() {
  const { t } = usePrefs();
  const { query } = useRoute();
  const filters = useMemo(() => parseFilters(query), [query]);
  const compact = useMediaQuery(COMPACT_QUERY);

  const region = shownRegion(filters.region, compact);
  const shown = useMemo(() => regionCodes(region), [region]);
  const { types: watchedTypes } = useWatchlist();
  const watched = useMemo(() => new Set(watchedTypes), [watchedTypes]);

  const catalog = useResource<InstanceCatalog>(CATALOG_PATH, { refreshMs: CATALOG_REFRESH_MS });
  const snapshots = useSnapshots(shown);

  const loaded = useMemo(() => {
    const data: Record<string, RegionSnapshot> = {};
    for (const [code, resource] of Object.entries(snapshots)) {
      if (resource.data) data[code] = resource.data;
    }
    return data;
  }, [snapshots]);

  const rows = useMemo(
    () => (catalog.data ? sortRows(buildRows(catalog.data, loaded, filters, { regions: shown, watched }), filters.sort, filters.dir, filters.chg) : []),
    [catalog.data, loaded, filters, shown, watched],
  );

  // The market panels read every type of the kind on screen: the detail filters narrow the list, not the market.
  const single = region === ALL_REGIONS ? undefined : shown[0];
  const market = single === undefined ? undefined : loaded[single];
  const quotes = useMemo(
    () => (catalog.data && market ? quotesOf(market, catalog.data, filters.mode, filters.chg) : null),
    [catalog.data, market, filters.mode, filters.chg],
  );

  const families = useMemo(() => {
    if (!catalog.data) return [];
    const names = new Set<string>();
    for (const spec of Object.values(catalog.data.specs)) {
      if (isGpuType(spec) === (filters.mode === 'gpu')) names.add(spec.family);
    }
    return [...names].sort(byName.compare);
  }, [catalog.data, filters.mode]);

  // The type the user came back from: the table gives its row the focus, whether its screen was
  // opened from a row, from the search or from a panel.
  const [returnTo, setReturnTo] = useState<string | null>(null);
  const opened = useRef<string | null>(null);
  useEffect(() => {
    if (filters.open) {
      opened.current = filters.open;
      setReturnTo(null);
    } else if (opened.current) {
      setReturnTo(opened.current);
      opened.current = null;
    }
  }, [filters.open]);

  const notes = notesOf(filters.chg, shown.length > 1);

  const state = loadState(catalog);
  if (state === 'failed') {
    return (
      <div className={styles.view}>
        <p className={styles.message} role="alert">
          {t('error.loadFailed')}{' '}
          <button type="button" className={styles.retry} onClick={() => reloadResource(CATALOG_PATH)}>
            {t('error.retry')}
          </button>
        </p>
      </div>
    );
  }
  if (state !== 'ready' || !catalog.data) {
    return (
      <div className={styles.view}>
        <p className={styles.message} role="status">
          {t(state === 'notReady' ? 'status.notReady' : 'status.loading')}
        </p>
      </div>
    );
  }

  // the screen of one type takes the place of the status
  if (filters.open) return <TypeView type={filters.open} catalog={catalog.data} filters={filters} compact={compact} />;

  const marketState = single === undefined ? 'ready' : loadState(snapshots[single]);
  const pending = t(WAIT_MESSAGE[marketState === 'ready' ? 'loading' : marketState]);
  // the count is of a list that is complete: not while a region can still add rows, or while none answered
  const listed = waitingFor(shown.map((code) => loadState(snapshots[code]))) === null;
  // said only of a list that is complete: a region that has not answered can still bring scores
  const scoreless = listed && !hasScores(catalog.data, loaded, shown, filters.mode);

  return (
    <div className={styles.view}>
      <ToolsRow filters={filters} compact={compact} />
      {single === undefined ? (
        <RegionCompare snapshots={snapshots} catalog={catalog.data} mode={filters.mode} period={filters.chg} />
      ) : (
        <div className={styles.market}>
          <MarketPulse quotes={quotes} period={filters.chg} pending={pending} />
          <GroupBars quotes={quotes} mode={filters.mode} period={filters.chg} pending={pending} />
          <Movers quotes={quotes} period={filters.chg} pending={pending} />
        </div>
      )}
      {single === undefined && filters.mode === 'gpu' ? <ScoreGrid snapshots={loaded} catalog={catalog.data} codes={shown} waiting={!listed} /> : null}
      <FilterBar filters={filters} families={families} count={listed ? rows.length : null} compact={compact} scoreless={scoreless} />
      {/* the room of the table: it scrolls inside, and is only as tall as its rows */}
      <div className={styles.tableRoom}>
        <StatusTable rows={rows} regions={shown} snapshots={snapshots} filters={filters} compact={compact} returnTo={returnTo} />
      </div>
      <dl className={styles.notes} data-notes="">
        {notes.map(([label, note]) => (
          <div key={label} className={styles.note}>
            <dt>{t(label)}</dt>
            <dd>{t(note)}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
