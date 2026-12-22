import type { ReactNode } from 'react';
import { formatGpu, formatUsd, INTERRUPTION_LABELS, type Fit, type MessageKey, type RegionInfo } from '@spot-monitor/shared';
import { usePrefs } from '../../app/prefs.js';
import { routeLink } from '../../app/router.js';
import util from '../../styles/util.module.css';
import find from '../find/FindView.module.css';
import { scoreCell } from '../status/StatusTable.js';
import type { FitRow } from './fitRows.js';
import { DEFAULT_GPU } from './gpuState.js';
import styles from './GpuView.module.css';

export const VERDICT_KEYS = { ok: 'gpu.fit.ok', tight: 'gpu.fit.tight', no: 'gpu.fit.no' } as const satisfies Record<Fit['verdict'], MessageKey>;

/** The share of the GPU memory left over, as a whole percentage; negative when the need is larger. */
export function headroomText(fit: Fit): string {
  return `${Math.round(fit.headroom * 100)}%`;
}

/** The screen of a type on the status screen, in the region this screen shows. */
export function typeHref(type: string, region: string): string {
  const query = new URLSearchParams({ open: type, mode: 'gpu' });
  if (region !== DEFAULT_GPU.region) query.set('region', region);
  return `/?${query.toString()}`;
}

type Column =
  | { id: string; kind: 'type' | 'gpu' | 'fit' | 'headroom' | 'gpus' | 'savings' | 'interruption'; head: string }
  | { id: string; kind: 'price' | 'score'; head: string; region: RegionInfo };

const TEXT_KINDS: ReadonlySet<Column['kind']> = new Set(['type', 'gpu', 'fit', 'gpus']);

export interface FitTableProps {
  /** the GPU types on screen, in their order */
  rows: FitRow[];
  /** the regions on screen, in their order */
  regions: readonly RegionInfo[];
  /** the value of `region` the screen shows: a short code or 'all' */
  region: string;
  compact?: boolean;
  /** said in place of the rows while there are none: no GPU type, or the regions have not answered */
  empty: { text: string; waiting: boolean };
}

/**
 * One line per GPU type: whether the chosen version fits, and the Spot status of each region on
 * screen beside it. One region has room for its savings and interruption range as well.
 */
export function FitTable({ rows, regions, region, compact = false, empty }: FitTableProps) {
  const { t } = usePrefs();
  const single = regions.length === 1;
  // a state in words has no room where regions stand side by side
  const bare = compact || !single;

  const columns: Column[] = [{ id: 'type', kind: 'type', head: t('col.type') }];
  if (!compact) columns.push({ id: 'gpu', kind: 'gpu', head: t('col.gpu') });
  columns.push({ id: 'fit', kind: 'fit', head: t('gpu.col.fit') }, { id: 'headroom', kind: 'headroom', head: t('gpu.col.headroom') });
  if (!compact) columns.push({ id: 'gpus', kind: 'gpus', head: t('gpu.col.gpus') });
  for (const info of regions) {
    const code = info.short.toUpperCase();
    columns.push({ id: `price-${info.short}`, kind: 'price', head: t('gpu.col.price', { region: code }), region: info });
    if (single && !compact) columns.push({ id: 'savings', kind: 'savings', head: t('col.savings') });
    columns.push({ id: `score-${info.short}`, kind: 'score', head: t('gpu.col.score', { region: code }), region: info });
    if (single && !compact) columns.push({ id: 'interruption', kind: 'interruption', head: t('detail.interruption') });
  }
  const only = single ? regions[0] : undefined;

  const cell = (column: Column, row: FitRow): ReactNode => {
    const { spec, fit } = row;
    switch (column.kind) {
      case 'type':
        return (
          <th key={column.id} scope="row" data-col="type" className={find.type}>
            <a {...routeLink(typeHref(spec.type, region))}>{spec.type}</a>
          </th>
        );
      case 'gpu':
        return (
          <td key={column.id} data-col="gpu" className={find.text} title={spec.gpu ? undefined : t('status.noGpu')}>
            {formatGpu(spec.gpu)}
          </td>
        );
      case 'fit':
        return fit ? (
          <td key={column.id} data-col="fit" className={styles.verdict} data-verdict={fit.verdict}>
            {t(VERDICT_KEYS[fit.verdict])}
          </td>
        ) : (
          <td key={column.id} data-col="fit" className={styles.verdict} title={t('gpu.fit.unknown')}>
            - <span className={util.visuallyHidden}>{t('gpu.fit.unknown')}</span>
          </td>
        );
      case 'headroom':
        return (
          <td key={column.id} data-col="headroom" className={find.num}>
            {fit ? headroomText(fit) : '-'}
          </td>
        );
      case 'gpus':
        return (
          <td key={column.id} data-col="gpus" className={find.text}>
            {fit?.gpus == null ? '-' : fit.gpus === 1 ? t('gpu.gpus.one') : t('gpu.gpus.many', { n: fit.gpus })}
          </td>
        );
      case 'price':
        return (
          <td key={column.id} data-col={column.id} className={find.num}>
            {formatUsd(row.regions[column.region.code]?.minSpot ?? null)}
          </td>
        );
      case 'score': {
        const summary = row.regions[column.region.code];
        const score = summary ? scoreCell(summary, t, bare) : { content: '-' };
        return (
          <td key={column.id} data-col={column.id} className={find.num} title={score.title}>
            {score.content}
          </td>
        );
      }
      case 'savings': {
        const pct = only ? row.regions[only.code]?.savingsPct : null;
        const known = pct != null && Number.isFinite(pct);
        return (
          <td key={column.id} data-col="savings" className={find.num} title={known ? undefined : t('status.noSavings')}>
            {known ? `${pct}%` : '-'}
          </td>
        );
      }
      case 'interruption': {
        const band = only ? row.regions[only.code]?.interruption : null;
        return (
          <td key={column.id} data-col="interruption" className={find.num} title={band == null ? t('status.noInterruption') : undefined}>
            {(band == null ? undefined : INTERRUPTION_LABELS[band]) ?? '-'}
          </td>
        );
      }
    }
  };

  return (
    <div className={rows.length === 0 && empty.waiting ? `${find.scroller} ${find.waiting}` : find.scroller}>
      <table className={find.table} data-fit-table="">
        <caption className={util.visuallyHidden}>{t('gpu.tableCaption')}</caption>
        <thead>
          <tr>
            {columns.map((column) => (
              <th key={column.id} scope="col" data-col={column.id} className={TEXT_KINDS.has(column.kind) ? find.headText : find.headNum}>
                {column.head}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.spec.type} className={`${find.row} ${styles.row}`} data-type={row.spec.type} data-fit={row.fit?.verdict ?? 'unknown'}>
              {columns.map((column) => cell(column, row))}
            </tr>
          ))}
          {rows.length === 0 ? (
            <tr>
              <td colSpan={columns.length} className={find.empty} {...(empty.waiting ? { 'data-wait': '' } : { 'data-empty': '' })}>
                {empty.text}
              </td>
            </tr>
          ) : null}
        </tbody>
      </table>
    </div>
  );
}
