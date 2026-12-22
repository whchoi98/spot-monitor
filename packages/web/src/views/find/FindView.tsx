import { useCallback, useMemo, useRef } from 'react';
import { REGIONS, type InstanceCatalog, type MessageKey, type RegionSnapshot } from '@spot-monitor/shared';
import { usePrefs } from '../../app/prefs.js';
import { setQuery, useRoute } from '../../app/router.js';
import { useMediaQuery } from '../../app/useMediaQuery.js';
import { reloadResource, useResource } from '../../app/useResource.js';
import { COMPACT_QUERY } from '../status/filters.js';
import { CATALOG_PATH, CATALOG_REFRESH_MS, collectedAt, loadState, waitingFor, WAIT_MESSAGE } from '../status/regionState.js';
import { useSnapshots } from '../status/useSnapshots.js';
import { selectedPairs, type Selected } from './copy.js';
import { CopyPanel } from './CopyPanel.js';
import { applyScore, buildCandidates, candidateOf, hasScores, MAX_SHOWN, MAX_TREND, parseFind, sortCandidates, toggleSelected, TOP_TREND, type Candidate } from './finder.js';
import { FindForm } from './FindForm.js';
import { FindTable } from './FindTable.js';
import styles from './FindView.module.css';
import { PriceBands } from './PriceBands.js';
import { TrendLines } from './TrendLines.js';

/**
 * Every region, whatever the conditions say: the index strip and the status bar of the page ask
 * for the same four snapshots, so this adds no request, and a selected candidate can be read
 * from a region the conditions leave out.
 */
const ALL_CODES = REGIONS.map((region) => region.code);
const NOTHING: Selected = { keys: [], types: [], regions: [], mixedArch: [] };

const NONE: Candidate[] = [];

/** The notes under the table: what the columns that are not plain readings mean. */
const NOTES: ReadonlyArray<[label: MessageKey, note: MessageKey]> = [
  ['find.col.score', 'find.note.score'],
  ['find.col.survival', 'find.note.survival'],
  ['find.col.perVcpu', 'find.note.perVcpu'],
  ['type.cheapestAz', 'find.note.az'],
];

/**
 * The finder: from what is needed (size, architecture, how stable, for how long) to the types and
 * regions that fit, one line per pair. Conditions and selection are read from the address.
 */
export function FindView() {
  const { lang, t } = usePrefs();
  const { query } = useRoute();
  const filters = useMemo(() => parseFind(query), [query]);
  const compact = useMediaQuery(COMPACT_QUERY);

  const catalog = useResource<InstanceCatalog>(CATALOG_PATH, { refreshMs: CATALOG_REFRESH_MS });
  const snapshots = useSnapshots(ALL_CODES);
  const loaded = useMemo(() => {
    const data: Record<string, RegionSnapshot> = {};
    for (const [code, resource] of Object.entries(snapshots)) {
      if (resource.data) data[code] = resource.data;
    }
    return data;
  }, [snapshots]);

  const wanted = REGIONS.filter((region) => filters.regions.length === 0 || filters.regions.includes(region.short));
  const states = wanted.map((region) => loadState(snapshots[region.code]));
  // the list is complete, and counted, when no region can still add candidates and one has answered
  const waiting = waitingFor(states);
  // Until then nothing is listed: the lines are in the order of their price, so every region that
  // answers would move the ones on screen. A region that fails has answered.
  const held = waiting === 'loading';
  const all = useMemo(() => (catalog.data && !held ? buildCandidates(catalog.data, loaded, filters) : NONE), [catalog.data, held, loaded, filters]);
  // the score condition has nothing to read where candidates fit and none of them has a score
  const scoreless = all.length > 0 && !hasScores(all);
  const list = useMemo(() => sortCandidates(applyScore(all, filters.minScore), filters.sort), [all, filters.minScore, filters.sort]);
  const shown = useMemo(() => list.slice(0, MAX_SHOWN), [list]);

  // only what the catalog knows counts as selected: the address can name anything
  const selected = useMemo(() => (catalog.data ? selectedPairs(filters.sel, catalog.data) : NOTHING), [filters.sel, catalog.data]);
  const selectedSet = useMemo(() => new Set(selected.keys), [selected]);
  const keysNow = useRef(selected.keys);
  keysNow.current = selected.keys;
  // a selection is many small steps: they share one history entry with the list they were made on
  const writeSelection = (keys: string[]): void => setQuery({ sel: keys.join(',') || null }, { replace: true });
  const toggle = useCallback((key: string) => writeSelection(toggleSelected(keysNow.current, key)), []);

  const trend = useMemo<{ list: Candidate[]; source: 'selected' | 'top' }>(() => {
    const picked = catalog.data ? selected.keys.flatMap((key) => candidateOf(key, catalog.data as InstanceCatalog, loaded) ?? []) : [];
    return picked.length > 0 ? { list: picked.slice(0, MAX_TREND), source: 'selected' } : { list: shown.slice(0, TOP_TREND), source: 'top' };
  }, [catalog.data, selected, loaded, shown]);
  const end = useMemo(() => {
    const times = Object.values(loaded).map(collectedAt);
    return times.length > 0 ? Math.max(...times) : null;
  }, [loaded]);

  const state = loadState(catalog);
  if (state === 'failed') {
    return (
      <div className={styles.view} data-view="find">
        <p className={styles.message} role="alert">
          {t('error.loadFailed')}{' '}
          <button type="button" className={styles.link} onClick={() => reloadResource(CATALOG_PATH)}>
            {t('error.retry')}
          </button>
        </p>
      </div>
    );
  }
  if (state !== 'ready' || !catalog.data) {
    return (
      <div className={styles.view} data-view="find">
        <p className={styles.message} role="status">
          {t(state === 'notReady' ? 'status.notReady' : 'status.loading')}
        </p>
      </div>
    );
  }

  const missing = wanted.flatMap((region, i) => {
    const regionState = states[i];
    return regionState === 'failed' || regionState === 'notReady' ? [{ region, state: regionState }] : [];
  });
  const total = list.length.toLocaleString(lang);
  const count = waiting !== null ? '' : list.length > shown.length ? t('find.shown', { n: total, shown: shown.length.toLocaleString(lang) }) : t('find.count', { n: total });
  const empty = waiting === null ? { text: t('find.empty'), waiting: false } : { text: t(WAIT_MESSAGE[waiting]), waiting: true };

  return (
    <div className={styles.view} data-view="find">
      <FindForm filters={filters} scoreless={scoreless} count={count} />
      {missing.length > 0 ? (
        <ul className={styles.missing} data-missing="">
          {missing.map(({ region, state: regionState }) => (
            <li key={region.code}>
              <span className={styles.code}>{region.short.toUpperCase()}</span> {t(WAIT_MESSAGE[regionState])}
            </li>
          ))}
        </ul>
      ) : null}
      <div className={styles.main}>
        <FindTable rows={shown} mode={filters.mode} hours={filters.hours} selected={selectedSet} empty={empty} compact={compact} onToggle={toggle} />
        <CopyPanel selected={selected} cap={filters.cap} onRemove={toggle} onClear={() => writeSelection([])} />
      </div>
      <div className={styles.charts}>
        <PriceBands candidates={shown} selected={selectedSet} emptyText={empty.text} onToggle={toggle} />
        <TrendLines candidates={trend.list} source={trend.source} end={end} />
      </div>
      <dl className={styles.notes} data-notes="">
        {NOTES.map(([label, note]) => (
          <div key={label} className={styles.note}>
            <dt>{t(label)}</dt>
            <dd>{t(note)}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
