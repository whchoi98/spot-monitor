import { useMemo } from 'react';
import { ScatterChart } from 'ztd-charts';
import { formatGiBytes, formatUsd, type Need } from '@spot-monitor/shared';
import { usePrefs } from '../../app/prefs.js';
import { Panel } from '../../components/Panel.js';
import find from '../find/FindView.module.css';
import type { FitRow } from './fitRows.js';
import { VERDICT_KEYS } from './FitTable.js';

const GIB = 2 ** 30;
const HEIGHT = 320;
/** names beside the points: the types the model fits on */
const MAX_LABELS = 8;

export interface FitPoint {
  type: string;
  /** the lowest hourly Spot price over the regions on screen */
  price: number;
  /** the GPU memory of the type, all its GPUs together */
  memGiB: number;
  /** the verdict in words: the name of the point's series */
  verdict: string;
}

export interface FitChartProps {
  /** the GPU types on screen */
  rows: FitRow[];
  need: Need;
  /** said in place of the chart while the regions have not answered; null when the rows are what there is */
  waitText: string | null;
}

/**
 * The price of every GPU type against its GPU memory, with the need as a line across: what is
 * above the line can hold the model, and the points furthest left are the cheapest way to do it.
 * GPU memory runs from 16 GiB to more than a thousand, so the axis is logarithmic.
 */
export function FitChart({ rows, need, waitText }: FitChartProps) {
  const { lang, t } = usePrefs();
  const points = useMemo<FitPoint[]>(
    () =>
      rows.flatMap((row) =>
        row.fit && row.minPrice != null && row.spec.gpu
          ? [{ type: row.spec.type, price: row.minPrice, memGiB: row.spec.gpu.memMiBTotal / 1024, verdict: t(VERDICT_KEYS[row.fit.verdict]) }]
          : [],
      ),
    [rows, t],
  );
  const fits = rows.reduce((n, row) => n + (row.fit?.verdict === 'ok' && row.minPrice != null ? 1 : 0), 0);
  const undrawn = rows.length - points.length;
  const refLines = useMemo(() => ({ y: need.totalBytes / GIB }), [need]);

  return (
    <Panel title={t('gpu.chart.title')} data-panel="fit">
      {points.length === 0 ? (
        <p className={find.quiet}>{waitText ?? t('gpu.chart.none')}</p>
      ) : (
        <>
          <div className={find.chart} data-chart="fit">
            <ScatterChart<FitPoint>
              data={points}
              x="price"
              y="memGiB"
              label="type"
              series="verdict"
              refLines={refLines}
              highlight={t('gpu.fit.ok')}
              yScale="log"
              xLabel={t('detail.usdPerHour')}
              yLabel={t('gpu.chart.y')}
              xFormat={formatUsd}
              format={(value: number) => value.toLocaleString(lang, { maximumFractionDigits: 0 })}
              maxLabels={Math.min(fits, MAX_LABELS)}
              height={HEIGHT}
              animate={false}
              ariaLabel={t('gpu.chart.label', { n: points.length.toLocaleString(lang), need: formatGiBytes(need.totalBytes) })}
            />
          </div>
          <p className={find.hint}>{t('gpu.chart.hint')}</p>
        </>
      )}
      {undrawn > 0 && waitText === null ? (
        <p className={find.hint} data-undrawn="">
          {t('gpu.chart.undrawn', { n: undrawn.toLocaleString(lang) })}
        </p>
      ) : null}
    </Panel>
  );
}
