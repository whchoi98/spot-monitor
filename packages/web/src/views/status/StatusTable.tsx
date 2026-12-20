import { useVirtualizer } from '@tanstack/react-virtual';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent, ReactNode } from 'react';
import {
  formatGiB,
  formatGpu,
  formatUsd,
  INTERRUPTION_LABELS,
  REGIONS,
  type MessageKey,
  type RegionSnapshot,
  type RegionSummary,
} from '@spot-monitor/shared';
import { usePrefs, type Prefs } from '../../app/prefs.js';
import { setQuery } from '../../app/router.js';
import type { Resource } from '../../app/useResource.js';
import { useWatchlist } from '../../app/watchlist.js';
import { ChangeText } from '../../components/ChangeText.js';
import { SortIcon } from '../../components/icons.js';
import { StarButton } from '../../components/StarButton.js';
import util from '../../styles/util.module.css';
import { COMPARE_COLUMNS, filtersToQuery, firstDir, type Filters, type RegionColumn } from './filters.js';
import { changeOf, type ChangePeriod } from './market.js';
import { RegionAge } from './RegionAge.js';
import { basisRange, finite } from './score.js';
import { loadState, waitingFor, WAIT_MESSAGE } from './regionState.js';
import type { Row } from './rows.js';
import { Spark } from './Spark.js';
import styles from './StatusTable.module.css';

// Sizes in px. The row height is --row-h of tokens.css; the two header rows stay in view above the rows.
const ROW_H = 36;
const HEAD_1 = 36;
const HEAD_2 = 32;
const HEAD_H = HEAD_1 + HEAD_2;
const WIDTH = { star: 36, type: 136, typeCompact: 124, vcpu: 56, mem: 92, gpu: 160, spot: 92, change: 92, trend: 112, savings: 68, score: 100, interruption: 84 } as const;
/**
 * Where regions stand side by side each column is as narrow as its widest value: four regions then
 * fit a 1,280px window, and a 1,440px window in GPU mode. The score gives up its meter for that.
 */
const COMPARE_WIDTH = { spot: 80, change: 84, score: 56 } as const satisfies Record<(typeof COMPARE_COLUMNS)[number], number>;
/** rows rendered beyond each edge of the view, so that a fast scroll does not show a gap */
const OVERSCAN = 8;

type SpecKey = 'vcpu' | 'mem' | 'gpu';
/** A column of a region: one the rows can be sorted by, or the trend, which has no single value to sort by. */
type RegionCell = RegionColumn | 'trend';

/** The columns of the one region on screen. */
const SINGLE_COLUMNS: readonly RegionCell[] = ['spot', 'change', 'trend', 'savings', 'score', 'interruption'];

const SPEC_LABEL: Record<SpecKey, MessageKey> = { vcpu: 'col.vcpu', mem: 'col.mem', gpu: 'col.gpu' };
const REGION_NOTE: Record<RegionCell, MessageKey> = {
  spot: 'note.spot',
  change: 'note.change',
  trend: 'note.trend',
  savings: 'note.savings',
  score: 'note.score',
  interruption: 'note.interruption',
};

interface ShownRegion {
  code: string;
  short: string;
  ko: string;
  en: string;
}

export interface StatusTableProps {
  /** the types to show, filtered and sorted */
  rows: Row[];
  /** codes of the regions whose columns are shown, in display order */
  regions: string[];
  snapshots: Record<string, Resource<RegionSnapshot>>;
  /** the table reads the mode, the sort and the period of a change; it writes the sort and the type to open to the address */
  filters: Filters;
  /** narrow screen: the region columns come right after the type */
  compact?: boolean;
  /** the type the user came back from: its row is brought into view and gets the focus, once */
  returnTo?: string | null | undefined;
}

/** `bare`: the number or '-' alone, where there is no room for the meter or for a state in words. */
export function scoreCell(s: RegionSummary, t: Prefs['t'], bare: boolean): { title?: string; content: ReactNode } {
  // a state the cell has no room to say: '-' on screen, the words for hover and for a screen reader
  const unsaid = (words: string) => ({
    title: words,
    content: (
      <>
        - <span className={util.visuallyHidden}>{words}</span>
      </>
    ),
  });
  if (s.scoreState === 'skipped') {
    const reason = t(s.scoreReason === 'fewer-than-3-sizes' ? 'status.scoreReason.fewerThan3' : 'status.scoreReason.limit');
    if (bare) return unsaid(`${t('status.scoreNotCollected')}: ${reason}`);
    return {
      title: reason,
      content: (
        <span className={styles.state}>
          {t('status.scoreNotCollected')} <span className={util.visuallyHidden}>{reason}</span>
        </span>
      ),
    };
  }
  if (s.scoreState === 'pending') {
    if (bare) return unsaid(`${t('status.scorePending')}: ${t('status.scorePendingNote')}`);
    return { title: t('status.scorePendingNote'), content: <span className={styles.state}>{t('status.scorePending')}</span> };
  }
  if (!finite(s.score)) return { title: t('status.noScore'), content: '-' };
  const range = s.scoreKind === 'family' ? basisRange(s.scoreBasis) : null;
  const label = range ? t('status.familyScore', range) : undefined;
  const hidden = label ? <span className={util.visuallyHidden}>{label}</span> : null;
  if (bare) {
    return {
      title: label,
      content: (
        <>
          {s.score} {hidden}
        </>
      ),
    };
  }
  return {
    title: label,
    content: (
      <span className={styles.score}>
        <span className={styles.meter} aria-hidden="true">
          <span style={{ width: `${Math.min(Math.max(s.score, 0), 10) * 10}%` }} />
        </span>
        <span className={styles.scoreValue}>{s.score}</span>
        {hidden}
      </span>
    ),
  };
}

function trendCell(s: RegionSummary, short: string, t: Prefs['t']): ReactNode {
  // a snapshot built before the trend was kept has none
  const known = (s.trend ?? []).filter(finite);
  const label = known.length < 2 ? '' : t('trend.range', { low: formatUsd(Math.min(...known)), high: formatUsd(Math.max(...known)) });
  return (
    <td key="trend" data-col={`${short}.trend`} className={styles.num}>
      <Spark values={s.trend} label={label} />
    </td>
  );
}

function regionCells(row: Row, region: ShownRegion, columns: readonly RegionCell[], period: ChangePeriod, compare: boolean, t: Prefs['t']): ReactNode {
  const has = Object.hasOwn(row.byRegion, region.code);
  const s = has ? row.byRegion[region.code] : undefined;
  if (!s) {
    // not offered there, or the snapshot of the region has not arrived: the header says which
    return (
      <td key={region.short} colSpan={columns.length} data-col={region.short} className={`${styles.none} ${styles.groupStart}`}>
        {has ? t('status.notOffered') : null}
      </td>
    );
  }
  // the region is in the column header, so the letter is enough to name the AZ
  const az = s.minAz?.startsWith(region.code) ? s.minAz.slice(region.code.length) : s.minAz;
  const score = scoreCell(s, t, compare);
  const cells: Record<RegionCell, ReactNode> = {
    spot: finite(s.minSpot) ? (
      <td key="spot" data-col={`${region.short}.spot`} className={`${styles.num} ${styles.groupStart}`} title={s.minAz ? `${s.minAz} (${s.minAzId})` : undefined}>
        <span className={styles.spot}>
          <span className={styles.az} aria-hidden="true">
            {az}
          </span>
          <span className={util.visuallyHidden}>{s.minAz}</span>
          <span>{formatUsd(s.minSpot)}</span>
        </span>
      </td>
    ) : (
      <td key="spot" data-col={`${region.short}.spot`} className={`${styles.num} ${styles.groupStart}`} title={t('status.noPrice')}>
        -
      </td>
    ),
    // a change that cannot be worked out is '-' with the reason, never 0%
    change: (
      <td key="change" data-col={`${region.short}.change`} className={styles.num}>
        <ChangeText value={changeOf(s, period)} />
      </td>
    ),
    trend: trendCell(s, region.short, t),
    savings: (
      <td key="savings" data-col={`${region.short}.savings`} className={styles.num} title={finite(s.savingsPct) ? undefined : t('status.noSavings')}>
        {finite(s.savingsPct) ? `${s.savingsPct}%` : '-'}
      </td>
    ),
    score: (
      <td key="score" data-col={`${region.short}.score`} className={styles.num} title={score.title}>
        {score.content}
      </td>
    ),
    interruption: (
      <td key="interruption" data-col={`${region.short}.interruption`} className={styles.num} title={s.interruption == null ? t('status.noInterruption') : undefined}>
        {(s.interruption == null ? undefined : INTERRUPTION_LABELS[s.interruption]) ?? '-'}
      </td>
    ),
  };
  return columns.map((column) => cells[column]);
}

function specCell(row: Row, key: SpecKey, t: Prefs['t']): ReactNode {
  const { spec } = row;
  if (key === 'gpu') {
    const { gpu } = spec;
    return (
      <td key={key} data-col={key} className={styles.text} title={gpu ? formatGpu(gpu) : t('status.noGpu')}>
        {gpu ? (
          // a long name gives way; the count and the memory always show
          <span className={styles.gpu}>
            <span className={styles.gpuName}>{gpu.name}</span> <span className={styles.gpuSize}>{formatGpu(gpu).slice(gpu.name.length + 1)}</span>
          </span>
        ) : (
          '-'
        )}
      </td>
    );
  }
  return (
    <td key={key} data-col={key} className={styles.num}>
      {key === 'vcpu' ? spec.vcpu : formatGiB(spec.memMiB)}
    </td>
  );
}

interface DataRowProps {
  row: Row;
  index: number;
  shown: ShownRegion[];
  specs: SpecKey[];
  columns: readonly RegionCell[];
  period: ChangePeriod;
  /** regions stand side by side */
  compare: boolean;
  compact: boolean;
  tabStop: boolean;
  t: Prefs['t'];
  onOpen(type: string): void;
  onFocus(type: string): void;
  onKey(event: KeyboardEvent<HTMLTableRowElement>, index: number): void;
}

const DataRow = memo(function DataRow({ row, index, shown, specs, columns, period, compare, compact, tabStop, t, onOpen, onFocus, onKey }: DataRowProps) {
  const { type } = row.spec;
  const specCells = specs.map((key) => specCell(row, key, t));
  const regionGroups = shown.map((region) => regionCells(row, region, columns, period, compare, t));
  return (
    <tr
      className={styles.row}
      data-type={type}
      data-index={index}
      // the two header rows come first
      aria-rowindex={index + 3}
      tabIndex={tabStop ? 0 : -1}
      onFocus={() => onFocus(type)}
      onKeyDown={(event) => onKey(event, index)}
      onClick={() => {
        // a drag that selected text is not a click on the row
        if (!window.getSelection()?.toString()) onOpen(type);
      }}
    >
      {/* one star is a tab stop, that of the row that is one: Tab goes row, star, out of the table */}
      <td data-col="star" className={styles.star}>
        <StarButton type={type} tabIndex={tabStop ? 0 : -1} />
      </td>
      <th scope="row" data-col="type" className={styles.type}>
        {type}
      </th>
      {compact ? regionGroups : specCells}
      {compact ? specCells : regionGroups}
    </tr>
  );
});

interface SortHeadProps {
  sortKey: string;
  label: string;
  title?: string;
  filters: Filters;
  className?: string;
  rowSpan?: number;
}

function SortHead({ sortKey, label, title, filters, className, rowSpan }: SortHeadProps) {
  const sorted = filters.sort === sortKey;
  const sortBy = () => {
    // a new column starts best first; the same column again turns around
    const dir = sorted ? (filters.dir === 'asc' ? 'desc' : 'asc') : firstDir(sortKey);
    const { sort, dir: dirValue } = filtersToQuery({ ...filters, sort: sortKey, dir });
    setQuery({ sort: sort ?? null, dir: dirValue ?? null });
  };
  return (
    <th
      scope="col"
      rowSpan={rowSpan}
      className={className}
      data-head={sortKey}
      aria-sort={sorted ? (filters.dir === 'asc' ? 'ascending' : 'descending') : undefined}
      title={title}
    >
      <button type="button" className={styles.sort} data-sort={sortKey} onClick={sortBy}>
        {sorted ? <SortIcon dir={filters.dir} /> : null}
        <span>{label}</span>
      </button>
    </th>
  );
}

/**
 * The status table: one row per instance type, one group of columns per region. Only the rows in
 * view are in the document; the header rows and the type column stay in place while the rest scrolls.
 */
export function StatusTable({ rows, regions, snapshots, filters, compact = false, returnTo }: StatusTableProps) {
  const { lang, t } = usePrefs();
  const scroller = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLTableSectionElement>(null);

  const shown = useMemo(() => REGIONS.filter((region) => regions.includes(region.code)), [regions]);
  const specs = useMemo<SpecKey[]>(() => (filters.mode === 'gpu' ? ['vcpu', 'mem', 'gpu'] : ['vcpu', 'mem']), [filters.mode]);
  // side by side, each region keeps what is compared; one region alone shows everything
  const compare = shown.length > 1;
  const columns: readonly RegionCell[] = compare ? COMPARE_COLUMNS : SINGLE_COLUMNS;
  const colCount = 2 + specs.length + shown.length * columns.length;
  const watchlist = useWatchlist();

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => ROW_H,
    overscan: OVERSCAN,
    // the rows start under the header rows, and a row scrolled to must not end up behind them
    scrollMargin: HEAD_H,
    scrollPaddingStart: HEAD_H,
  });
  const items = virtualizer.getVirtualItems();
  const firstItem = items[0];
  const lastItem = items[items.length - 1];
  const padTop = firstItem ? firstItem.start - HEAD_H : 0;
  const padBottom = lastItem ? virtualizer.getTotalSize() - (lastItem.end - HEAD_H) : 0;

  // The row with the tab stop is remembered by type, so it survives sorting and refreshes.
  const [active, setActive] = useState<string | null>(null);
  const wantFocus = useRef(false);
  const indexOf = useMemo(() => new Map(rows.map((row, index) => [row.spec.type, index])), [rows]);
  const activeIndex = (active == null ? undefined : indexOf.get(active)) ?? -1;
  const inDocument = firstItem && lastItem ? activeIndex >= firstItem.index && activeIndex <= lastItem.index : false;
  const offset = virtualizer.scrollOffset ?? 0;
  const tabStop = inDocument ? activeIndex : (items.find((item) => item.start >= offset + HEAD_H)?.index ?? firstItem?.index ?? 0);

  const moveTo = useCallback(
    (index: number) => {
      const target = rows[index];
      if (!target) return;
      wantFocus.current = true;
      setActive(target.spec.type);
      virtualizer.scrollToIndex(index, { align: 'auto' });
    },
    [rows, virtualizer],
  );

  // after a move the row may only just have entered the document
  useLayoutEffect(() => {
    if (!wantFocus.current || activeIndex < 0) return;
    const target = body.current?.querySelector<HTMLElement>(`tr[data-index="${activeIndex}"]`);
    if (!target) return;
    wantFocus.current = false;
    target.focus({ preventScroll: true });
  });

  // Until every region has answered, a snapshot can still move a row.
  const settled = shown.every((region) => loadState(snapshots[region.code]) !== 'loading');

  // Back from a type: its row is where the user left the list.
  const returned = useRef<string | null>(null);
  useEffect(() => {
    if (returnTo == null) {
      returned.current = null;
      return;
    }
    if (returnTo === returned.current || rows.length === 0 || !settled) return;
    returned.current = returnTo;
    const index = indexOf.get(returnTo);
    // a type the filters no longer list has no row to go back to
    if (index !== undefined) moveTo(index);
  }, [returnTo, indexOf, rows.length, settled, moveTo]);

  const openType = useCallback((type: string) => {
    setQuery({ open: type });
  }, []);

  const onKey = useCallback(
    (event: KeyboardEvent<HTMLTableRowElement>, index: number) => {
      if (event.target !== event.currentTarget || event.ctrlKey || event.metaKey || event.altKey) return;
      const page = Math.max(1, Math.floor(((scroller.current?.clientHeight ?? 0) - HEAD_H) / ROW_H) - 1);
      let next: number;
      switch (event.key) {
        case 'Enter':
        case ' ': {
          const type = rows[index]?.spec.type;
          if (type) openType(type);
          event.preventDefault();
          return;
        }
        case 'ArrowDown':
          next = index + 1;
          break;
        case 'ArrowUp':
          next = index - 1;
          break;
        case 'PageDown':
          next = index + page;
          break;
        case 'PageUp':
          next = index - page;
          break;
        case 'Home':
          next = 0;
          break;
        case 'End':
          next = rows.length - 1;
          break;
        default:
          return;
      }
      event.preventDefault();
      moveTo(Math.min(Math.max(next, 0), rows.length - 1));
    },
    [rows, moveTo, openType],
  );

  const fullLabel = (column: RegionCell): string => {
    if (column === 'change') return t(filters.chg === '7d' ? 'col.change7d' : 'col.change1d');
    if (column === 'score') return t(filters.mode === 'gpu' ? 'col.score' : 'col.familyScore');
    return t(`col.${column}`);
  };
  // side by side the name is as short as the column: the period alone, the score without its kind
  const regionLabel = (column: RegionCell): string => {
    if (compare && column === 'change') return t(filters.chg === '7d' ? 'tools.period.7d' : 'tools.period.1d');
    if (compare && column === 'score') return t('col.score');
    return fullLabel(column);
  };
  const regionNote = (column: RegionCell): string => {
    const full = fullLabel(column);
    return full === regionLabel(column) ? t(REGION_NOTE[column]) : `${full}: ${t(REGION_NOTE[column])}`;
  };
  const widthOf = (column: RegionCell): number => (compare && Object.hasOwn(COMPARE_WIDTH, column) ? COMPARE_WIDTH[column as keyof typeof COMPARE_WIDTH] : WIDTH[column]);

  const typeWidth = compact ? WIDTH.typeCompact : WIDTH.type;
  const specCols = specs.map((key) => <col key={key} style={{ width: WIDTH[key] }} />);
  const regionCols = shown.flatMap((region) => columns.map((column) => <col key={`${region.short}.${column}`} style={{ width: widthOf(column) }} />));
  const minWidth =
    WIDTH.star + typeWidth + specs.reduce((sum, key) => sum + WIDTH[key], 0) + shown.length * columns.reduce((sum, column) => sum + widthOf(column), 0);

  const specHeads = specs.map((key) => (
    <SortHead key={key} sortKey={key} label={t(SPEC_LABEL[key])} filters={filters} rowSpan={2} className={key === 'gpu' ? styles.headText : styles.headNum} />
  ));
  const regionHeads = shown.map((region) => (
    <th key={region.short} scope="colgroup" colSpan={columns.length} data-head={region.short} className={`${styles.regionHead} ${styles.groupStart}`}>
      <span className={styles.region}>
        <span className={styles.regionName}>
          <span className={styles.regionShort} data-part="code">
            {region.short.toUpperCase()}
          </span>
          <span className={styles.regionLong}>{lang === 'ko' ? region.ko : region.en}</span>
        </span>
        <RegionAge code={region.code} resource={snapshots[region.code]} />
      </span>
    </th>
  ));

  // No row: an empty watchlist says how to fill it; a region that has not answered is not a filter that went too far.
  const waiting = waitingFor(shown.map((region) => loadState(snapshots[region.code])));
  const emptyMessage: MessageKey = filters.watch && watchlist.types.length === 0 ? 'watch.empty' : waiting ? WAIT_MESSAGE[waiting] : 'status.empty';

  const sizes = { '--head-1': `${HEAD_1}px`, '--head-2': `${HEAD_2}px`, '--star-w': `${WIDTH.star}px` } as CSSProperties;

  return (
    <div ref={scroller} className={styles.scroller} style={sizes}>
      <table className={styles.table} style={{ minWidth }} aria-rowcount={rows.length + 2}>
        <caption className={util.visuallyHidden}>{t('status.tableCaption')}</caption>
        <colgroup>
          <col style={{ width: WIDTH.star }} />
          <col style={{ width: typeWidth }} />
          {compact ? regionCols : specCols}
          {compact ? specCols : regionCols}
        </colgroup>
        <thead>
          <tr className={styles.head1} aria-rowindex={1}>
            <th scope="col" rowSpan={2} data-head="star" className={styles.cornerStar}>
              <span className={util.visuallyHidden}>{t('col.watch')}</span>
            </th>
            <SortHead sortKey="type" label={t('col.type')} filters={filters} rowSpan={2} className={styles.corner} />
            {compact ? regionHeads : specHeads}
            {compact ? specHeads : regionHeads}
          </tr>
          <tr className={styles.head2} aria-rowindex={2}>
            {shown.flatMap((region) =>
              columns.map((column, i) =>
                column === 'trend' ? (
                  // a line has no single value to sort by
                  <th key={`${region.short}.trend`} scope="col" data-head={`${region.short}.trend`} title={t(REGION_NOTE.trend)} className={styles.headNum}>
                    {regionLabel(column)}
                  </th>
                ) : (
                  <SortHead
                    key={`${region.short}.${column}`}
                    sortKey={`${region.short}.${column}`}
                    label={regionLabel(column)}
                    title={regionNote(column)}
                    filters={filters}
                    className={i === 0 ? `${styles.headNum} ${styles.groupStart}` : styles.headNum}
                  />
                ),
              ),
            )}
          </tr>
        </thead>
        <tbody ref={body}>
          {padTop > 0 ? (
            <tr className={styles.pad} aria-hidden="true">
              <td colSpan={colCount} style={{ height: padTop }} />
            </tr>
          ) : null}
          {items.map((item) => {
            const row = rows[item.index];
            if (!row) return null;
            return (
              <DataRow
                key={row.spec.type}
                row={row}
                index={item.index}
                shown={shown}
                specs={specs}
                columns={columns}
                period={filters.chg}
                compare={compare}
                compact={compact}
                tabStop={item.index === tabStop}
                t={t}
                onOpen={openType}
                onFocus={setActive}
                onKey={onKey}
              />
            );
          })}
          {padBottom > 0 ? (
            <tr className={styles.pad} aria-hidden="true">
              <td colSpan={colCount} style={{ height: padBottom }} />
            </tr>
          ) : null}
        </tbody>
      </table>
      {rows.length === 0 ? (
        <p className={styles.empty} data-empty="">
          {t(emptyMessage)}
        </p>
      ) : null}
    </div>
  );
}
