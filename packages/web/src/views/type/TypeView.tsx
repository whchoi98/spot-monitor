import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { DAY_SEC, HOME_REGION, REGIONS, WEEK_SEC, type InstanceCatalog, type RegionSnapshot, type SeriesResponse } from '@spot-monitor/shared';
import { usePrefs } from '../../app/prefs.js';
import { routeLink, useRoute } from '../../app/router.js';
import { reloadResource, useResource } from '../../app/useResource.js';
import { ArrowLeftIcon } from '../../components/icons.js';
import { Panel } from '../../components/Panel.js';
import { Segmented } from '../../components/Segmented.js';
import { AzTable } from '../status/detail/AzTable.js';
import detail from '../status/detail/detail.module.css';
import { seriesPath } from '../status/detail/HistoryChart.js';
import { PriceHistory, type PriceView } from '../status/detail/PriceHistory.js';
import { ScoreHistory } from '../status/detail/ScoreHistory.js';
import { ALL_REGIONS, regionPatch, shownRegion, type Filters } from '../status/filters.js';
import { azSuffix, collectedAt, loadState, snapshotPath } from '../status/regionState.js';
import { summariesOf } from '../status/rows.js';
import { useSnapshots } from '../status/useSnapshots.js';
import { CollectedFacts } from './CollectedFacts.js';
import { QuoteHeader, type RegionQuote } from './QuoteHeader.js';
import { minSeries, rangeOf } from './range.js';
import { RegionGaps } from './RegionGaps.js';
import { RegionQuotes } from './RegionQuotes.js';
import styles from './TypeView.module.css';
import { WatchRail } from './WatchRail.js';

/** the periods a history can be read over, in days; the API keeps 90 */
const PERIODS = ['7', '14', '30', '90'] as const;
type Period = (typeof PERIODS)[number];
/** the history the ranges of the quote are read from: the longest one the API keeps */
const RANGE_DAYS = 90;
/** the collection adds a point every 10 minutes at most */
const HISTORY_REFRESH_MS = 10 * 60_000;
const ALL_CODES = REGIONS.map((region) => region.code);
const NO_CODES: string[] = [];
/** a field the user types in uses Escape itself; a choice of the screen does not */
const TYPING = 'input:not([type="radio"]):not([type="checkbox"]), select, textarea, [contenteditable="true"]';

const byName = new Intl.Collator('en', { numeric: true });

export interface TypeViewProps {
  /** the instance type to show: the `open` value of the address */
  type: string;
  catalog: InstanceCatalog;
  /** the address, read: the region, the period of a change and the rest to keep on the way back */
  filters: Filters;
  /** narrow screen: one region at a time on the status screen, so "all regions" means the first */
  compact?: boolean;
}

/**
 * Everything about one instance type, in place of the status screen: its quote in the region of
 * the address, the price and score histories, the AZs, the same type in every region and a list
 * of types to go on to. The heading takes the focus when a type opens; Escape and the link at the
 * top go back to the status screen, where the row of the type gets the focus.
 */
export function TypeView({ type, catalog, filters, compact = false }: TypeViewProps) {
  const { lang, t } = usePrefs();
  const { query, setQuery } = useRoute();
  const id = useId();
  const spec = Object.hasOwn(catalog.specs, type) ? catalog.specs[type] : undefined;

  // The comparison of the status screen names no region: this screen starts on the first one that offers the type.
  const selected = shownRegion(filters.region, compact);
  const region = useMemo(() => {
    const named = selected === ALL_REGIONS ? REGIONS.find((r) => (catalog.regions[r.code]?.offerings[type]?.length ?? 0) > 0) : REGIONS.find((r) => r.short === selected);
    return named ?? REGIONS[0]!;
  }, [selected, catalog, type]);

  // every region answers for the comparison; nothing is asked for a type the catalog does not know
  const snapshots = useSnapshots(spec ? ALL_CODES : NO_CODES);
  const resource = snapshots[region.code];
  const snapshot: RegionSnapshot | null = resource?.data ?? null;
  const status = useMemo(() => snapshot?.types.find((s) => s.type === type) ?? null, [snapshot, type]);
  const summary = snapshot && status ? (summariesOf(snapshot).get(type) ?? null) : null;

  // One history gives the range of 7 days and of 90. A type the region does not offer has none to ask for.
  const history = useResource<SeriesResponse>(status ? seriesPath('price', region.code, type, RANGE_DAYS) : null, { refreshMs: HISTORY_REFRESH_MS });
  const ranges = useMemo(() => {
    if (!snapshot || !history.data) return { week: null, quarter: null };
    const end = collectedAt(snapshot);
    const series = history.data.series;
    return { week: rangeOf(minSeries(series, end - WEEK_SEC, end)), quarter: rangeOf(minSeries(series, end - RANGE_DAYS * DAY_SEC, end)) };
  }, [snapshot, history.data]);

  const [period, setPeriod] = useState<Period>('14');
  // a choice of this screen: it is not kept in the address
  const [priceView, setPriceView] = useState<PriceView>('line');
  const days = Number(period);
  const [pickedAz, setPickedAz] = useState<string | null>(null);
  const azNames = useMemo(() => (status ? status.azs.map((az) => az.az).sort(byName.compare) : []), [status]);
  const highlightAz = pickedAz != null && azNames.includes(pickedAz) ? pickedAz : (summary?.minAz ?? azNames[0] ?? null);
  const highlight = highlightAz == null ? null : azSuffix(highlightAz, region.code);

  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, [type]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      const target = event.target instanceof Element ? event.target : null;
      // a chart with a range selected clears the range with this key
      if (target?.closest('[data-has-range]')) return;
      if (target?.closest(TYPING)) return;
      setQuery({ open: null });
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [setQuery]);

  /** the address of this screen with some of its values changed */
  const hrefWith = (patch: Record<string, string | null>): string => {
    const next = new URLSearchParams(query);
    for (const [name, value] of Object.entries(patch)) {
      if (value == null) next.delete(name);
      else next.set(name, value);
    }
    const text = next.toString();
    return text ? `/?${text}` : '/';
  };

  const back = (
    <a className={styles.back} data-back="" {...routeLink(hrefWith({ open: null }))}>
      <ArrowLeftIcon />
      {t('type.back')}
    </a>
  );

  if (!spec) {
    return (
      <div className={styles.view} data-view="type">
        <div className={styles.bar}>{back}</div>
        <section className={styles.quote}>
          <h2 ref={heading} tabIndex={-1} className={styles.title}>
            {type}
          </h2>
          <p className={styles.notice}>{t('detail.unknownType')}</p>
        </section>
      </div>
    );
  }

  const state = loadState(resource);
  let message: ReactNode = null;
  if (state === 'failed') {
    message = (
      <p className={styles.quiet} role="alert">
        {t('error.loadFailed')}{' '}
        <button type="button" className={styles.retry} onClick={() => reloadResource(snapshotPath(region.code))}>
          {t('error.retry')}
        </button>
      </p>
    );
  } else if (state !== 'ready' || !snapshot) {
    message = (
      <p className={styles.quiet} role="status">
        {t(state === 'notReady' ? 'status.notReady' : 'status.loading')}
      </p>
    );
  } else if (!status || !summary) {
    message = <p className={styles.notice}>{t('detail.notOffered')}</p>;
  }
  const quote: RegionQuote | null = message == null && status && summary ? { status, summary, ...ranges } : null;

  return (
    <div className={styles.view} data-view="type">
      <div className={styles.bar}>
        {back}
        {/* the forecast is of one Region: the home Region stands in for "every Region" */}
        <a
          className={styles.forecast}
          data-forecast-link=""
          {...routeLink(`/forecast?${new URLSearchParams({ region: selected === ALL_REGIONS ? HOME_REGION : region.code, type }).toString()}`)}
        >
          {t('forecast.open')}
        </a>
        <Segmented
          legend={t('tools.region')}
          name="region"
          value={region.short}
          options={REGIONS.map((r) => ({ value: r.short, label: `${r.short.toUpperCase()} ${r[lang]}`, face: r.short.toUpperCase() }))}
          onChange={(short) => setQuery(regionPatch(filters, short))}
        />
      </div>

      <div className={styles.grid}>
        <div className={styles.body}>
          <QuoteHeader spec={spec} headingRef={heading} quote={quote}>
            {message}
          </QuoteHeader>

          {quote && snapshot ? (
            <>
              <div className={detail.controls}>
                <div className={detail.control}>
                  <span className={detail.controlLabel} aria-hidden="true">
                    {t('detail.period')}
                  </span>
                  <Segmented<Period>
                    legend={t('detail.period')}
                    name={`${id}-period`}
                    value={period}
                    options={PERIODS.map((value) => ({ value, label: t('detail.days', { n: value }) }))}
                    onChange={setPeriod}
                  />
                </div>
                <div className={detail.control}>
                  <span className={detail.controlLabel} aria-hidden="true">
                    {t('chart.view')}
                  </span>
                  <Segmented<PriceView>
                    legend={t('chart.view')}
                    name={`${id}-view`}
                    value={priceView}
                    options={[
                      { value: 'line', label: t('chart.view.line') },
                      { value: 'candle', label: t('chart.view.candle') },
                    ]}
                    onChange={setPriceView}
                  />
                </div>
                {azNames.length > 1 && highlightAz != null ? (
                  <div className={detail.control}>
                    <span className={detail.controlLabel} aria-hidden="true">
                      {t('detail.highlight')}
                    </span>
                    <Segmented
                      legend={t('detail.highlight')}
                      name={`${id}-az`}
                      value={highlightAz}
                      options={azNames.map((az) => ({ value: az, label: az, face: azSuffix(az, region.code) }))}
                      onChange={setPickedAz}
                    />
                  </div>
                ) : null}
              </div>

              <PriceHistory regionCode={region.code} type={type} days={days} pricesAt={snapshot.pricesAt} highlight={highlight} view={priceView} />
              <ScoreHistory
                regionCode={region.code}
                type={type}
                days={days}
                configId={quote.status.scoreConfigId}
                summary={quote.summary}
                scoresAt={snapshot.scoresAt}
              />
            </>
          ) : null}
        </div>

        <div className={styles.side}>
          {quote ? (
            <Panel title={t('detail.azTable')} level={3} data-panel="type-azs">
              <AzTable status={quote.status} summary={quote.summary} period={filters.chg} />
            </Panel>
          ) : null}
          <RegionQuotes type={type} snapshots={snapshots} current={region.code} period={filters.chg} hrefOf={(short) => hrefWith(regionPatch(filters, short))} />
          <RegionGaps type={type} snapshots={snapshots} />
          {quote && snapshot ? (
            <Panel title={t('type.collected')} level={3} data-panel="type-collected">
              <CollectedFacts snapshot={snapshot} />
            </Panel>
          ) : null}
        </div>

        <WatchRail spec={spec} catalog={catalog} snapshot={snapshot} period={filters.chg} hrefOf={(other) => hrefWith({ open: other })} />
      </div>
    </div>
  );
}
