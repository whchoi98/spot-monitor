import { memo, type ReactNode } from 'react';
import { formatGiB, formatGpu, formatUsd, INTERRUPTION_LABELS, survivalText, type MessageKey, type SurvivalHours } from '@spot-monitor/shared';
import { usePrefs, type Prefs } from '../../app/prefs.js';
import { routeLink } from '../../app/router.js';
import util from '../../styles/util.module.css';
import { Spark } from '../status/Spark.js';
import { scoreCell } from '../status/StatusTable.js';
import { MAX_SELECTED, type Candidate, type FindFilters } from './finder.js';
import styles from './FindView.module.css';
import { candidateName, hoursText } from './labels.js';

type Column = 'select' | 'type' | 'vcpu' | 'mem' | 'gpu' | 'region' | 'az' | 'price' | 'perVcpu' | 'savings' | 'score' | 'interruption' | 'survival' | 'trend';

const WIDE: readonly Column[] = ['select', 'type', 'vcpu', 'mem', 'gpu', 'region', 'az', 'price', 'perVcpu', 'savings', 'score', 'interruption', 'survival', 'trend'];
/** what a narrow screen keeps: enough to choose by, and the rest is one press away on the screen of the type */
const NARROW: readonly Column[] = ['select', 'type', 'region', 'price', 'score', 'interruption', 'survival'];

const HEAD: Record<Column, MessageKey> = {
  select: 'find.col.select',
  type: 'col.type',
  vcpu: 'col.vcpu',
  mem: 'col.mem',
  gpu: 'col.gpu',
  region: 'find.col.region',
  az: 'type.cheapestAz',
  price: 'find.col.price',
  perVcpu: 'find.col.perVcpu',
  savings: 'col.savings',
  score: 'find.col.score',
  interruption: 'detail.interruption',
  survival: 'find.col.survival',
  trend: 'col.trend',
};
const TEXT_COLUMNS: ReadonlySet<Column> = new Set(['select', 'type', 'gpu', 'region', 'az']);

const finite = (value: number | null | undefined): value is number => value != null && Number.isFinite(value);

/** The screen of a type in the region of the row: the status screen opens it from its address. */
function typeHref(candidate: Candidate, mode: FindFilters['mode']): string {
  const query = new URLSearchParams({ open: candidate.spec.type, region: candidate.region.short });
  if (mode === 'gpu') query.set('mode', 'gpu');
  return `/?${query.toString()}`;
}

interface RowProps {
  candidate: Candidate;
  columns: readonly Column[];
  mode: FindFilters['mode'];
  hours: SurvivalHours;
  selected: boolean;
  /** the selection takes no more */
  full: boolean;
  bare: boolean;
  lang: Prefs['lang'];
  t: Prefs['t'];
  onToggle(key: string): void;
}

const Row = memo(function Row({ candidate, columns, mode, hours, selected, full, bare, lang, t, onToggle }: RowProps) {
  const { spec, region, summary } = candidate;
  const name = candidateName(candidate);
  const off = full && !selected;
  const score = scoreCell(summary, t, bare);
  const stay = survivalText(summary.interruption, hours);
  const known = (summary.trend ?? []).filter(finite);

  const cells: Record<Column, ReactNode> = {
    select: (
      <td key="select" data-col="select" className={styles.pick} title={off ? t('find.selectLimit', { n: MAX_SELECTED }) : undefined}>
        <input type="checkbox" name="sel" value={candidate.key} checked={selected} disabled={off} aria-label={t('find.select', { name })} onChange={() => onToggle(candidate.key)} />
      </td>
    ),
    type: (
      <th key="type" scope="row" data-col="type" className={styles.type}>
        <a {...routeLink(typeHref(candidate, mode))}>{spec.type}</a> <span className={styles.arch}>{spec.arch.join(', ')}</span>
      </th>
    ),
    vcpu: (
      <td key="vcpu" data-col="vcpu" className={styles.num}>
        {spec.vcpu}
      </td>
    ),
    mem: (
      <td key="mem" data-col="mem" className={styles.num}>
        {formatGiB(spec.memMiB)}
      </td>
    ),
    gpu: (
      <td key="gpu" data-col="gpu" className={styles.text} title={spec.gpu ? formatGpu(spec.gpu) : t('status.noGpu')}>
        {formatGpu(spec.gpu)}
      </td>
    ),
    region: (
      <td key="region" data-col="region" className={styles.text} title={region[lang]}>
        <span className={styles.code}>{region.short.toUpperCase()}</span> <span className={styles.regionName}>{region[lang]}</span>
      </td>
    ),
    az: (
      // the ID names the same AZ in every account; the name is the one of this site's account
      <td key="az" data-col="az" className={`${styles.text} ${styles.code}`} title={summary.minAz ?? undefined}>
        {summary.minAzId ?? summary.minAz ?? '-'}
      </td>
    ),
    price: (
      <td key="price" data-col="price" className={styles.num}>
        {formatUsd(candidate.price)}
      </td>
    ),
    perVcpu: (
      <td key="perVcpu" data-col="perVcpu" className={styles.num}>
        {formatUsd(candidate.perVcpu)}
      </td>
    ),
    savings: (
      <td key="savings" data-col="savings" className={styles.num} title={finite(summary.savingsPct) ? undefined : t('status.noSavings')}>
        {finite(summary.savingsPct) ? `${summary.savingsPct}%` : '-'}
      </td>
    ),
    score: (
      <td key="score" data-col="score" className={styles.num} title={score.title}>
        {score.content}
      </td>
    ),
    interruption: (
      <td key="interruption" data-col="interruption" className={styles.num} title={summary.interruption == null ? t('status.noInterruption') : undefined}>
        {(summary.interruption == null ? undefined : INTERRUPTION_LABELS[summary.interruption]) ?? '-'}
      </td>
    ),
    // an estimate from a band: without the band there is nothing to estimate from, and no 100% to show in its place
    survival: stay ? (
      <td key="survival" data-col="survival" className={styles.num}>
        {t(`survival.${stay.kind}`, { a: stay.a, b: stay.b ?? '' })}
      </td>
    ) : (
      <td key="survival" data-col="survival" className={styles.num} title={t('survival.none')}>
        - <span className={util.visuallyHidden}>{t('survival.none')}</span>
      </td>
    ),
    trend: (
      <td key="trend" data-col="trend" className={styles.num}>
        <Spark values={summary.trend} label={known.length < 2 ? '' : t('trend.range', { low: formatUsd(Math.min(...known)), high: formatUsd(Math.max(...known)) })} />
      </td>
    ),
  };

  return (
    <tr className={styles.row} data-candidate={candidate.key} data-selected={selected ? '' : undefined}>
      {columns.map((column) => cells[column])}
    </tr>
  );
});

export interface FindTableProps {
  /** the candidates on screen, in their order */
  rows: Candidate[];
  mode: FindFilters['mode'];
  hours: SurvivalHours;
  selected: ReadonlySet<string>;
  /** said in place of the rows while there are none: nothing fits, or the regions have not answered */
  empty: { text: string; waiting: boolean } | null;
  compact?: boolean;
  onToggle(key: string): void;
}

/** One line per type and region that fits, with the cheapest AZ of that region. */
export function FindTable({ rows, mode, hours, selected, empty, compact = false, onToggle }: FindTableProps) {
  const { lang, t } = usePrefs();
  const columns = (compact ? NARROW : WIDE).filter((column) => column !== 'gpu' || mode === 'gpu');
  const full = selected.size >= MAX_SELECTED;

  return (
    <div className={rows.length === 0 && empty?.waiting ? `${styles.scroller} ${styles.waiting}` : styles.scroller}>
      <table className={styles.table} data-mode={mode}>
        <caption className={util.visuallyHidden}>{t('find.tableCaption')}</caption>
        <thead>
          <tr>
            {columns.map((column) => (
              <th key={column} scope="col" data-col={column} className={TEXT_COLUMNS.has(column) ? styles.headText : styles.headNum}>
                {column === 'survival' ? `${t(HEAD[column])} ${hoursText(t, hours)}` : t(HEAD[column])}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((candidate) => (
            <Row
              key={candidate.key}
              candidate={candidate}
              columns={columns}
              mode={mode}
              hours={hours}
              selected={selected.has(candidate.key)}
              full={full}
              bare={compact}
              lang={lang}
              t={t}
              onToggle={onToggle}
            />
          ))}
          {rows.length === 0 && empty ? (
            <tr>
              <td colSpan={columns.length} className={styles.empty} {...(empty.waiting ? { 'data-wait': '' } : { 'data-empty': '' })}>
                {empty.text}
              </td>
            </tr>
          ) : null}
        </tbody>
      </table>
    </div>
  );
}
