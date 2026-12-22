import { useMemo } from 'react';
import { formatUsd } from '@spot-monitor/shared';
import { LineChart } from 'ztd-charts';
import type { ForecastRow } from './rows.js';

const HEIGHT = 200;
/** A placement score is from 1 to 10: the axis shows all of it, so a range near an end reads as such. */
const SCORE_DOMAIN: [number, number] = [1, 10];
const formatScore = (value: number): string => String(Math.round(value * 10) / 10);

interface ForecastChartProps {
  kind: 'price' | 'score';
  rows: ForecastRow[];
  /** the forecast time in epoch seconds: where the past ends and the range starts */
  generatedAt: number;
  /** what the chart shows, in the language of the page; it says that the forecast is an estimate */
  label: string;
  /**
   * What the value and the two ends of its range are called, in the language of the page. The
   * library writes the names of the fields it reads into the tooltip and into the table it keeps
   * for screen readers, so the rows are handed to it under these names.
   */
  columns: { value: string; low: string; high: string };
}

/** One series with its forecast: the past as a line, the estimate as a dashed line inside its P10 to P90 range. */
export function ForecastChart({ kind, rows, generatedAt, label, columns }: ForecastChartProps) {
  const annotations = useMemo(() => [{ type: 'forecast' as const, from: generatedAt * 1000 }], [generatedAt]);
  const { value, low, high } = columns;
  const data = useMemo(() => rows.map((row) => ({ t: row.t, [value]: row.value, [low]: row.low, [high]: row.high })), [rows, value, low, high]);
  return (
    <LineChart
      data={data}
      x="t"
      y={value}
      xType="date"
      lower={low}
      upper={high}
      bandFrom="forecast"
      annotations={annotations}
      {...(kind === 'score' ? { yDomain: SCORE_DOMAIN } : {})}
      format={kind === 'price' ? formatUsd : formatScore}
      height={HEIGHT}
      animate={false}
      ariaLabel={label}
    />
  );
}
