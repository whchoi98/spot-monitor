import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { REFERENCE_DAYS, formatUsd, isStale } from '@spot-monitor/shared';
import type { ExplainResponse, ForecastResponse, ForecastSummary, HorizonForecast, InstanceCatalog, MessageKey, SeriesPoint, SeriesResponse } from '@spot-monitor/shared';
import { HttpError, postJson } from '../../app/api.js';
import { usePrefs } from '../../app/prefs.js';
import { shortDateTime, useNow } from '../../app/time.js';
import { reloadResource, useResource } from '../../app/useResource.js';
import { getVisitorPass, resetVisitorPass } from '../../app/visitorPass.js';
import { useWatchlist } from '../../app/watchlist.js';
import { Panel } from '../../components/Panel.js';
import { seriesPath } from '../status/detail/HistoryChart.js';
import { CATALOG_PATH, CATALOG_REFRESH_MS, loadState } from '../status/regionState.js';
import { AccuracyBlock } from './AccuracyBlock.js';
import { EXPLAIN_PATH, defaultAz, forecastPath } from './cards.js';
import { ForecastChart } from './ForecastChart.js';
import styles from './ForecastView.module.css';
import { CHART_DAYS, chartRows, scoreRange } from './rows.js';
import { ScoreProfile } from './ScoreProfile.js';

/** The forecast job runs once an hour: a card asks again well inside that. */
const FORECAST_REFRESH_MS = 5 * 60_000;
const SERIES_REFRESH_MS = 10 * 60_000;
/** The wait before the one automatic retry of a refused read when the answer names none. */
const REFUSED_WAIT_SEC = 60;

/**
 * Asks once more, by itself, for a path whose read the server refused for its rate limit (429),
 * after the wait the answer names or a minute. Once per path: a second refusal stays on the card
 * with its button, so a read is never asked for in a loop. True while that retry is still to come.
 */
function useRefusedRetry(path: string | null, error: Error | null, lost: boolean): boolean {
  const retried = useRef<string | null>(null);
  const due = lost && path != null && error instanceof HttpError && error.status === 429 && retried.current !== path;
  useEffect(() => {
    if (!due || path == null) return undefined;
    const waitSec = (error instanceof HttpError ? error.retryAfterSec : null) ?? REFUSED_WAIT_SEC;
    const timer = setTimeout(() => {
      retried.current = path;
      reloadResource(path);
    }, waitSec * 1000);
    return () => clearTimeout(timer);
  }, [due, path, error]);
  return due;
}
const NO_POINTS: readonly SeriesPoint[] = [];

/** `pass` of a failed request: the browser got no visitor pass (it keeps no cookie), so running it again changes nothing. */
type Explain = { phase: 'idle' } | { phase: 'running' } | { phase: 'failed'; pass: boolean } | { phase: 'done'; answer: ExplainResponse };

const SCORE_MISSING: Readonly<Record<NonNullable<ForecastSummary['scoreMissing']>, MessageKey>> = {
  short: 'forecast.score.missing.short',
  'no-config': 'forecast.score.missing.no-config',
  value: 'forecast.skip.value',
  engine: 'forecast.skip.engine',
};

/** A score configuration is named `t:<type>` or `f:<family>`: the screen shows the name alone. */
const configName = (id: string): string => id.slice(id.indexOf(':') + 1);

/** One explanation request. A pass the server refuses is asked for again once: the clocks may differ, or the key changed. */
/** The header a page of another site cannot add to a request without this server's leave: the server refuses an explanation without it. */
const OWN_HEADER = { 'x-spot-monitor': '1' };

async function askExplanation(type: string, region: string): Promise<ExplainResponse> {
  const send = async (): Promise<ExplainResponse> => postJson<ExplainResponse>(EXPLAIN_PATH, { type, region }, { ...OWN_HEADER, 'x-visitor-pass': await getVisitorPass() });
  try {
    return await send();
  } catch (error) {
    if (!(error instanceof HttpError) || error.status !== 401) throw error;
    resetVisitorPass();
    return send();
  }
}

/** The estimates of both horizons: the median, its P10 to P90 range and its direction in words. */
function Horizons({ kind, horizons }: { kind: 'price' | 'score'; horizons: readonly HorizonForecast[] }) {
  const { t } = usePrefs();
  return (
    <dl className={styles.horizons}>
      {horizons.map((horizon) => {
        const value = kind === 'score' ? scoreRange(horizon) : horizon;
        const show = (v: number): string => (kind === 'score' ? String(v) : formatUsd(v));
        return (
          <div key={horizon.horizon} className={styles.horizon} data-horizon={horizon.horizon}>
            <dt>{t(`forecast.horizon.${horizon.horizon}`)}</dt>
            <dd>
              <span>
                <span className={styles.mid} data-mid="">
                  {show(value.mid)}
                </span>
                <span className={styles.unit}>{t('forecast.p50')}</span>
              </span>
              <span className={styles.range} data-range="">
                {t('forecast.range', { low: show(value.low), high: show(value.high) })}
              </span>
              <span data-direction={horizon.direction}>{t(`forecast.dir.${horizon.direction}`)}</span>
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

interface ForecastCardProps {
  type: string;
  /** a Region code */
  region: string;
}

/**
 * The forecast of one type in one Region: the price by AZ and the placement score of the Region,
 * each with its range and its chart, the explanation, and how far earlier forecasts were off.
 * Every number here is an estimate, and the card says so.
 */
export function ForecastCard({ type, region }: ForecastCardProps) {
  const { lang, t } = usePrefs();
  const now = useNow();
  const watch = useWatchlist();
  const path = forecastPath(type, region);
  const resource = useResource<ForecastResponse>(path, { refreshMs: FORECAST_REFRESH_MS });
  const catalog = useResource<InstanceCatalog>(CATALOG_PATH, { refreshMs: CATALOG_REFRESH_MS });
  const [explain, setExplain] = useState<Explain>({ phase: 'idle' });
  const [pickedAz, setPickedAz] = useState<string | null>(null);

  const answered = explain.phase === 'done' ? explain.answer : null;
  const loaded = resource.data?.forecast ?? null;
  // an explanation that just came back shows at once; a later forecast of the server takes its place
  const summary = answered?.forecast && (!loaded || answered.forecast.generatedAt >= loaded.generatedAt) ? answered.forecast : loaded;
  const usage = answered?.usage ?? resource.data?.usage ?? null;
  const profile = resource.data?.profile ?? null;

  const price = summary?.price ?? null;
  const score = summary?.score ?? null;
  const azName = price ? (pickedAz != null && price.azs.some((az) => az.az === pickedAz) ? pickedAz : summary ? defaultAz(summary) : null) : null;
  const az = price?.azs.find((entry) => entry.az === azName) ?? null;
  const generatedAt = summary?.generatedAt ?? 0;

  const pricePath = az ? seriesPath('price', region, type, CHART_DAYS) : null;
  const scorePath = score ? seriesPath('score', region, score.configId, CHART_DAYS) : null;
  const priceSeries = useResource<SeriesResponse>(pricePath, { refreshMs: SERIES_REFRESH_MS });
  const scoreSeries = useResource<SeriesResponse>(scorePath, { refreshMs: SERIES_REFRESH_MS });
  // A read that failed and left nothing from an earlier one: its chart is not drawn, because a
  // line that starts at the forecast time would say that the series has no past.
  const priceLost = priceSeries.error != null && priceSeries.data == null;
  const scoreLost = scoreSeries.error != null && scoreSeries.data == null;
  const priceRetry = useRefusedRetry(pricePath, priceSeries.error, priceLost);
  const scoreRetry = useRefusedRetry(scorePath, scoreSeries.error, scoreLost);
  const lostPaths = [priceLost ? pricePath : null, scoreLost ? scorePath : null].filter((lost): lost is string => lost != null);
  // every read that is missing is one the page asks for again by itself
  const retryComes = lostPaths.length > 0 && (!priceLost || priceRetry) && (!scoreLost || scoreRetry);
  const priceRows = useMemo(() => {
    if (!az || priceLost) return [];
    const history = priceSeries.data?.series.find((entry) => entry.az === az.az)?.points ?? NO_POINTS;
    return chartRows({ history, forecast: az, generatedAt });
  }, [az, priceLost, priceSeries.data, generatedAt]);
  const scoreRows = useMemo(() => {
    if (!score || scoreLost) return [];
    // the score of a Region comes as one series
    return chartRows({ history: scoreSeries.data?.series[0]?.points ?? NO_POINTS, forecast: score, generatedAt });
  }, [score, scoreLost, scoreSeries.data, generatedAt]);

  const run = useCallback(() => {
    setExplain({ phase: 'running' });
    askExplanation(type, region).then(
      (answer) => setExplain({ phase: 'done', answer }),
      (error: unknown) => setExplain({ phase: 'failed', pass: error instanceof HttpError && error.status === 401 }),
    );
  }, [type, region]);

  const watchButton = watch.has(type) ? null : (
    <button type="button" className={styles.button} onClick={() => watch.toggle(type)}>
      {t('forecast.watch.add')}
    </button>
  );

  if (!summary) {
    const state = loadState(resource);
    let message: ReactNode;
    if (state === 'ready') {
      message = <p className={styles.quiet}>{t('forecast.none')}</p>;
    } else if (state === 'loading') {
      message = (
        <p className={styles.quiet} role="status">
          {t('status.loading')}
        </p>
      );
    } else {
      message = (
        <p className={styles.quiet} role="alert">
          {t('error.loadFailed')}{' '}
          <button type="button" className={styles.button} onClick={() => reloadResource(path)}>
            {t('error.retry')}
          </button>
        </p>
      );
    }
    return (
      <Panel title={type} actions={watchButton} className={styles.card} data-card={type}>
        {message}
      </Panel>
    );
  }

  const specs = catalog.data?.specs;
  const gpu = specs != null && Object.hasOwn(specs, type) && specs[type]?.gpu != null;
  const explanation = summary.explanation;
  // The server answers a stored explanation as it is for `explainCacheSec`: a new run is offered only after that.
  const windowSec = resource.data?.explainCacheSec ?? null;
  const again = explanation != null && windowSec != null && now - explanation.madeAt >= windowSec;
  const running = explain.phase === 'running';
  let live = '';
  if (running) live = t('forecast.explain.running');
  else if (explain.phase === 'failed') live = t(explain.pass ? 'forecast.refused.pass' : 'forecast.refused.failed');
  else if (answered?.refused === 'limit-day' && answered.scope === 'address') live = t('forecast.refused.limit-address');
  else if (answered?.refused) live = t(`forecast.refused.${answered.refused}`, { limit: answered.usage.limit.toLocaleString(lang) });
  else if (answered) live = t(answered.made ? 'forecast.explain.done' : 'forecast.explain.cached');

  return (
    <Panel title={type} meta={summary.model} actions={watchButton} className={styles.card} data-card={type}>
      <div className={styles.body}>
        <div>
          <p className={styles.head} data-head="">
            {t('forecast.madeAt')} {shortDateTime(lang, summary.generatedAt)}. {t('forecast.allEstimates')}
          </p>
          {isStale(summary.generatedAt, now) ? (
            <p className={styles.stale} data-stale="">
              {t('forecast.stale', { time: shortDateTime(lang, summary.generatedAt) })}
            </p>
          ) : null}
          {lostPaths.length > 0 ? (
            <p className={styles.lost} role="status" data-series-failed="">
              <span>{t(retryComes ? 'forecast.series.refused' : 'forecast.series.failed')}</span>
              <button type="button" className={styles.button} onClick={() => lostPaths.forEach(reloadResource)}>
                {t('forecast.series.retry')}
              </button>
            </p>
          ) : null}
        </div>

        <section className={styles.block} data-price="">
          <h3 className={styles.blockTitle}>{t('forecast.price')}</h3>
          {!price ? (
            <p className={styles.quiet} data-price-none="">
              {t('forecast.price.none')}
            </p>
          ) : (
            <>
              {az ? (
                <>
                  <label className={styles.field}>
                    <span>{t('forecast.az')}</span>
                    <select className={styles.select} value={az.az} onChange={(event) => setPickedAz(event.target.value)}>
                      {price.azs.map((entry) => (
                        <option key={entry.az} value={entry.az}>
                          {entry.az} ({entry.azId})
                        </option>
                      ))}
                    </select>
                  </label>
                  <p className={styles.now} data-now="">
                    {t('forecast.now')} <span className={styles.figure}>{formatUsd(az.last)}</span>
                  </p>
                  <Horizons kind="price" horizons={az.horizons} />
                  {az.historyDays < REFERENCE_DAYS ? (
                    <p className={styles.reference} data-reference="">
                      {t('forecast.reference.days', { n: az.historyDays })}
                    </p>
                  ) : null}
                  {priceRows.length > 0 ? (
                    <div className={styles.chart}>
                      <ForecastChart kind="price" rows={priceRows} generatedAt={generatedAt} label={t('forecast.chart.price', { type, az: az.az })} columns={{ value: t('forecast.col.price'), low: t('forecast.col.low'), high: t('forecast.col.high') }} />
                    </div>
                  ) : null}
                </>
              ) : (
                <p className={styles.quiet} data-price-none="">
                  {t('forecast.price.noAz')}
                </p>
              )}
              {price.skipped.length > 0 ? (
                <ul className={styles.skipped} data-skipped="">
                  {price.skipped.map((skipped) => (
                    <li key={skipped.az}>
                      <span className={styles.code}>{skipped.az}</span> {t(`forecast.skip.${skipped.reason}`)}
                    </li>
                  ))}
                </ul>
              ) : null}
            </>
          )}
        </section>

        <section className={styles.block} data-score="">
          <h3 className={styles.blockTitle}>{t('forecast.score')}</h3>
          {score ? (
            <>
              <p className={styles.scope} data-scope="">
                {t('forecast.score.scope')}, {t(score.kind === 'family' ? 'forecast.score.config.family' : 'forecast.score.config.type', { name: configName(score.configId) })}
              </p>
              <p className={styles.now} data-now="">
                {t('forecast.score.now')} <span className={styles.figure}>{Math.round(score.last)}</span>
              </p>
              <Horizons kind="score" horizons={score.horizons} />
              {score.historyDays < REFERENCE_DAYS ? (
                <p className={styles.reference} data-reference="">
                  {t(score.historyDays < 1 ? 'forecast.reference.underDay' : 'forecast.reference.under14')}
                </p>
              ) : null}
              {scoreRows.length > 0 ? (
                <div className={styles.chart}>
                  <ForecastChart kind="score" rows={scoreRows} generatedAt={generatedAt} label={t('forecast.chart.score', { type })} columns={{ value: t('forecast.col.score'), low: t('forecast.col.low'), high: t('forecast.col.high') }} />
                </div>
              ) : null}
              {profile?.cells ? <ScoreProfile cells={profile.cells} days={profile.days} /> : null}
            </>
          ) : (
            <p className={styles.quiet} data-score-missing={summary.scoreMissing ?? ''}>
              {t(summary.scoreMissing ? SCORE_MISSING[summary.scoreMissing] : 'forecast.score.none')}
            </p>
          )}
        </section>

        <section className={styles.block} data-explanation="">
          <h3 className={styles.blockTitle}>{t('forecast.explain')}</h3>
          {explanation ? (
            <>
              {explanation.basedOn !== summary.generatedAt ? (
                <p className={styles.reference} data-older="">
                  {t('forecast.explain.older')}
                </p>
              ) : null}
              <p className={styles.summary} data-summary="">
                {explanation.summary[lang]}
              </p>
              <p className={styles.grounds} data-grounds="">
                <span className={styles.groundsLabel}>{t('forecast.explain.grounds')}</span> {explanation.rationale[lang]}
              </p>
              <dl className={styles.facts}>
                <div className={styles.fact}>
                  <dt>{t('forecast.explain.advice')}</dt>
                  <dd data-advice="">{explanation.recommendedAz}</dd>
                </div>
                <div className={styles.fact}>
                  <dt>{t('forecast.explain.confidence')}</dt>
                  <dd data-confidence={explanation.confidence}>{t(`forecast.confidence.${explanation.confidence}`)}</dd>
                </div>
                <div className={styles.fact}>
                  <dt>{t('forecast.explain.madeAt')}</dt>
                  <dd data-made="">{shortDateTime(lang, explanation.madeAt)}</dd>
                </div>
              </dl>
            </>
          ) : (
            <p className={styles.quiet}>{t('forecast.explain.none')}</p>
          )}
          <div className={styles.run}>
            {explanation && !again ? null : (
              <button type="button" className={styles.button} disabled={running} onClick={run}>
                {t(again ? 'forecast.explain.again' : 'forecast.explain.run')}
              </button>
            )}
            {usage ? <span data-usage="">{t('forecast.explain.left.day', { n: Math.max(0, usage.limit - usage.used).toLocaleString(lang) })}</span> : null}
            {answered ? <span data-visitor-left="">{t('forecast.explain.left.visitor', { n: answered.visitorLeft })}</span> : null}
          </div>
          <p className={styles.live} aria-live="polite" data-explain-state={explain.phase}>
            {live}
          </p>
        </section>

        <AccuracyBlock kind="price" rows={summary.accuracy.price} group={gpu ? 'gpu' : 'general'} />
        <AccuracyBlock kind="score" rows={summary.accuracy.score} group="score" />
      </div>
    </Panel>
  );
}
