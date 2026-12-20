import { useCallback, useMemo } from 'react';
import { ScatterChart, type ChartEvent } from 'ztd-charts';
import { formatUsd, INTERRUPTION_LABELS } from '@spot-monitor/shared';
import { usePrefs } from '../../app/prefs.js';
import { Panel } from '../../components/Panel.js';
import type { Candidate } from './finder.js';
import styles from './FindView.module.css';
import { candidateName } from './labels.js';

const BANDS = INTERRUPTION_LABELS.length;
/** the row of a type without an interruption value: under the others */
const NONE_ROW = -1;
/** how far from the line of its row a point can sit, in rows */
const SPREAD = 0.3;
const HEIGHT = 320;
/** names beside the points: the selected ones */
const MAX_LABELS = 8;

export interface BandPoint {
  key: string;
  name: string;
  price: number;
  /** index into INTERRUPTION_LABELS; null without a value */
  band: number | null;
  /** the row of the band: the lowest band is the top row */
  row: number;
  /** where the point is drawn: its row, moved a little so that equal prices do not cover each other */
  y: number;
}

/** A number from 0 up to 1 made from a text, the same every time: a point keeps its place when the list around it changes. */
function unit(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) / 0x1_0000_0000;
}

function pointOf(candidate: Candidate): BandPoint {
  const band = candidate.summary.interruption;
  const row = band == null ? NONE_ROW : BANDS - 1 - band;
  return { key: candidate.key, name: candidateName(candidate), price: candidate.price, band, row, y: row + (unit(candidate.key) * 2 - 1) * SPREAD };
}

export interface PriceBandsProps {
  /** the candidates on screen */
  candidates: Candidate[];
  selected: ReadonlySet<string>;
  /** said in place of the chart while there is no candidate */
  emptyText: string;
  onToggle(key: string): void;
}

/**
 * The hourly price of every candidate on screen, one row per interruption band: what a lower
 * price costs in stability. A selected candidate is drawn in the accent color, and pressing a
 * point selects it or takes it out.
 */
export function PriceBands({ candidates, selected, emptyText, onToggle }: PriceBandsProps) {
  const { t } = usePrefs();
  const points = useMemo(() => candidates.map(pointOf), [candidates]);
  const hasNone = points.some((point) => point.band == null);
  const marked = points.reduce((n, point) => n + (selected.has(point.key) ? 1 : 0), 0);

  const rowLabel = useCallback(
    (value: number): string => {
      const row = Math.round(value);
      return row === NONE_ROW ? t('find.band.none') : (INTERRUPTION_LABELS[BANDS - 1 - row] ?? '');
    },
    [t],
  );
  const highlight = useCallback((point: BandPoint) => selected.has(point.key), [selected]);
  const press = useCallback(
    (event: ChartEvent<BandPoint>) => {
      if (event.datum) onToggle(event.datum.key);
    },
    [onToggle],
  );
  const yDomain = useMemo<[number, number]>(() => [hasNone ? NONE_ROW - 0.5 : -0.5, BANDS - 0.5], [hasNone]);

  return (
    <Panel title={t('find.bands.title')} data-panel="bands">
      {points.length === 0 ? (
        <p className={styles.quiet}>{emptyText}</p>
      ) : (
        <>
          <div className={styles.chart} data-chart="bands">
            <ScatterChart<BandPoint>
              data={points}
              x="price"
              y="y"
              label="name"
              xLabel={t('detail.usdPerHour')}
              yLabel={t('detail.interruption')}
              xFormat={formatUsd}
              format={rowLabel}
              yDomain={yDomain}
              highlight={marked > 0 ? highlight : 'none'}
              maxLabels={Math.min(marked, MAX_LABELS)}
              onClick={press}
              height={HEIGHT}
              animate={false}
              ariaLabel={t('find.bands.label', { n: points.length })}
            />
          </div>
          <p className={styles.hint}>{t('find.bands.hint')}</p>
        </>
      )}
    </Panel>
  );
}
