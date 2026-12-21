import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { LineChart, type ChartEvent, type XRange } from 'ztd-charts';
import { formatUsd, type MessageKey, type SeriesResponse } from '@spot-monitor/shared';
import { usePrefs } from '../../../app/prefs.js';
import { durationText, shortDateTime } from '../../../app/time.js';
import { reloadResource, useResource } from '../../../app/useResource.js';
import { azSuffix, loadState } from '../regionState.js';
import { gridStepSec, rangeStats, sampleSeries, toChartRows, type ChartRow } from './chartRows.js';
import styles from './detail.module.css';

/** the collection adds a point every 10 minutes at most */
export const SERIES_REFRESH_MS = 10 * 60_000;
const DAY_SEC = 86400;

export type HistoryKind = 'price' | 'score';

/** The address of a history, with its values always in the same order so that one history is one cached answer. */
export function seriesPath(kind: HistoryKind, regionCode: string, subject: string, days: number): string {
  const query = new URLSearchParams({ kind, region: regionCode, [kind === 'price' ? 'type' : 'config']: subject, days: String(days) });
  return `/api/series?${query.toString()}`;
}

interface HistoryChartProps {
  kind: HistoryKind;
  title: MessageKey;
  /** null: there is nothing to ask for, and `children` say why */
  path: string | null;
  regionCode: string;
  days: number;
  /** when the values were last collected, epoch seconds: the chart ends there */
  collectedAt: number | null;
  /** the line to draw in the accent color: an AZ by its suffix, or `lineName` */
  highlight: string | null;
  /** what to call the line of a history that has one value for the region and none per AZ */
  lineName?: string;
  /** read out as the name of the chart */
  label: string;
  /** what the two charts of a panel share, so that pointing at one shows the same time on the other */
  syncId: string;
  children?: ReactNode;
}

const signed = (pct: number): string => `${pct > 0 ? '+' : ''}${pct.toFixed(1)}%`;
const formatScore = (value: number): string => String(Math.round(value));

/**
 * One history of a type in a region: a step line per AZ, or one line for the region, all read at
 * the same times. Dragging a range on the price chart lists what every AZ did inside it.
 */
export function HistoryChart({ kind, title, path, regionCode, days, collectedAt, highlight, lineName, label, syncId, children }: HistoryChartProps) {
  const { t, lang } = usePrefs();
  const resource = useResource<SeriesResponse>(path, { refreshMs: SERIES_REFRESH_MS });
  const stepSec = gridStepSec(days);

  const rows = useMemo<ChartRow[]>(() => {
    const series = resource.data?.series ?? [];
    // the last value stays in effect until the collection that confirmed it
    let end = collectedAt ?? 0;
    for (const entry of series) {
      const last = entry.points[entry.points.length - 1];
      if (last && last[0] > end) end = last[0];
    }
    if (end <= 0) return [];
    // a history of the region as a whole comes under the name of the region
    const named = series.map((entry) => ({ az: lineName != null && entry.az === regionCode ? lineName : azSuffix(entry.az, regionCode), points: entry.points }));
    return toChartRows(sampleSeries(named, { from: end - days * DAY_SEC, to: end, stepSec }));
  }, [resource.data, collectedAt, days, stepSec, regionCode, lineName]);

  const times = useMemo(() => [...new Set(rows.map((row) => row.t))].sort((a, b) => a - b), [rows]);

  // a range belongs to the history it was dragged on
  const [picked, setPicked] = useState<{ path: string; range: XRange } | null>(null);
  const range = picked != null && picked.path === path ? picked.range : null;
  const from = range ? times[range.from] : undefined;
  const to = range ? times[range.to] : undefined;
  const stats = from != null && to != null ? rangeStats(rows, from, to) : null;

  const state = path == null ? 'none' : loadState(resource);
  const format = kind === 'price' ? formatUsd : formatScore;

  // The chart names a position by its day alone; a reading needs its hour, and the value of every AZ at it.
  const byTime = useMemo(() => {
    const read = new Map<number, ChartRow[]>();
    for (const row of rows) {
      const list = read.get(row.t);
      if (list) list.push(row);
      else read.set(row.t, [row]);
    }
    return read;
  }, [rows]);
  const tooltip = useCallback(
    (event: ChartEvent<ChartRow>) => {
      const at = Number(event.key);
      const read = [...(byTime.get(at) ?? [])].sort((a, b) => b.v - a.v);
      return (
        <div className={styles.tip}>
          <div className={styles.tipTime}>{shortDateTime(lang, at / 1000)}</div>
          {read.map((row) => (
            <div key={row.az} className={styles.tipRow} data-az={row.az} data-highlight={row.az === highlight ? '' : undefined}>
              <span className={styles.tipName}>{row.az}</span>
              <span className={styles.tipValue}>{format(row.v)}</span>
            </div>
          ))}
        </div>
      );
    },
    [byTime, lang, highlight, format],
  );

  let body: ReactNode = null;
  if (state === 'loading') {
    body = (
      <p className={styles.quiet} role="status">
        {t('status.loading')}
      </p>
    );
  } else if (state === 'failed' || state === 'notReady') {
    body = (
      <p className={styles.quiet} role="alert">
        {t('detail.loadFailed')}{' '}
        <button type="button" className={styles.retry} onClick={() => path != null && reloadResource(path)}>
          {t('error.retry')}
        </button>
      </p>
    );
  } else if (state === 'ready' && rows.length === 0) {
    body = <p className={styles.quiet}>{t('detail.noHistory')}</p>;
  } else if (state === 'ready') {
    body = (
      <>
        <div className={styles.chart} data-chart={kind} data-has-range={range ? '' : undefined}>
          <LineChart<ChartRow>
            data={rows}
            x="t"
            y="v"
            series="az"
            xType="date"
            curve="step"
            aggregate="last"
            highlight={highlight ?? undefined}
            brush={kind === 'price'}
            onBrush={kind === 'price' && path != null ? (next) => setPicked(next ? { path, range: next } : null) : undefined}
            format={format}
            tooltip={tooltip}
            yDomain={kind === 'score' ? [1, 10] : undefined}
            yLabel={kind === 'price' ? t('detail.usdPerHour') : undefined}
            height={kind === 'price' ? 240 : 180}
            animate={false}
            syncId={syncId}
            ariaLabel={label}
          />
        </div>
        <p className={styles.note}>
          {t('detail.sampled', { step: durationText(lang, stepSec) })}
          {kind === 'price' ? `. ${t('detail.brushHint')}` : null}
        </p>
        {stats && from != null && to != null ? (
          <div className={styles.tableBox} data-range="">
            <table className={styles.azTable}>
              <caption className={styles.rangeCaption}>
                {t('detail.range', { from: shortDateTime(lang, from / 1000), to: shortDateTime(lang, to / 1000) })}
              </caption>
              <thead>
                <tr>
                  <th scope="col" className={styles.text}>
                    {t('detail.az')}
                  </th>
                  <th scope="col">{t('detail.rangeStart')}</th>
                  <th scope="col">{t('detail.rangeEnd')}</th>
                  <th scope="col">{t('detail.rangeChange')}</th>
                  <th scope="col">{t('detail.rangeLow')}</th>
                  <th scope="col">{t('detail.rangeHigh')}</th>
                </tr>
              </thead>
              <tbody>
                {stats.map((stat) => (
                  <tr key={stat.az} data-az={stat.az}>
                    <th scope="row" className={styles.text}>
                      {stat.az}
                    </th>
                    <td>{stat.first == null ? '-' : format(stat.first)}</td>
                    <td>{stat.last == null ? '-' : format(stat.last)}</td>
                    <td>{stat.changePct == null ? '-' : signed(stat.changePct)}</td>
                    <td>{stat.low == null ? '-' : format(stat.low)}</td>
                    <td>{stat.high == null ? '-' : format(stat.high)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </>
    );
  }

  return (
    <section className={styles.history}>
      <h3 className={styles.sectionTitle}>{t(title)}</h3>
      {children}
      {body}
    </section>
  );
}
