import { Fragment, useId, useMemo } from 'react';
import { REGIONS, type JobStatus, type MessageKey, type ScoreRolloutStatus, type StatusResponse } from '@spot-monitor/shared';
import { usePrefs } from '../../app/prefs.js';
import { durationText, useNow } from '../../app/time.js';
import { reloadResource, useResource } from '../../app/useResource.js';
import { Panel } from '../../components/Panel.js';
import { ClockTime, Time } from '../../components/Time.js';
import util from '../../styles/util.module.css';
import styles from './CollectView.module.css';
import { ALL_REGIONS, groupJobs, healthCounts, jobHealth, type Health } from './health.js';

export const STATUS_PATH = '/api/status';
/** The status is asked for again this often while the screen is open. */
const REFRESH_MS = 30_000;

const HEALTHS: readonly Health[] = ['ok', 'late', 'failed', 'never'];
/** A job without a name here shows under the name the API gives it. */
const JOB_NAMES: Readonly<Record<string, MessageKey>> = {
  prices: 'collect.job.prices',
  scores: 'collect.job.scores',
  advisor: 'collect.job.advisor',
  catalog: 'collect.job.catalog',
  backfill: 'collect.job.backfill',
};
const SCORE_STATES = ['active', 'pending', 'skipped'] as const;

function LoadFailed() {
  const { t } = usePrefs();
  return (
    <p className={styles.failed} role="alert">
      {t('collect.loadFailed')}{' '}
      <button type="button" className={styles.retry} onClick={() => reloadResource(STATUS_PATH)}>
        {t('error.retry')}
      </button>
    </p>
  );
}

/** How many jobs are in each health, so that a problem shows before the table is read. */
function HealthCounts({ jobs, now }: { jobs: readonly JobStatus[]; now: number }) {
  const { lang, t } = usePrefs();
  const counts = healthCounts(jobs, now);
  return (
    <div role="group" aria-label={t('collect.counts')}>
      <dl className={styles.counts} data-health-counts>
        {HEALTHS.map((health) => (
          <div key={health} className={styles.count} data-health={health} data-zero={counts[health] === 0 ? '' : undefined}>
            <dt>{t(`collect.health.${health}`)}</dt>
            <dd data-stat={health}>{counts[health].toLocaleString(lang)}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function RegionName({ region }: { region: string }) {
  const { lang, t } = usePrefs();
  if (region === ALL_REGIONS) return <>{t('collect.allRegions')}</>;
  const known = REGIONS.find((r) => r.code === region);
  if (!known) return <span className={styles.short}>{region}</span>;
  return (
    <>
      {/* the code as the index strip and the status table write it */}
      <span className={styles.short}>{known.short.toUpperCase()}</span> <span className={styles.regionName}>{lang === 'ko' ? known.ko : known.en}</span>
    </>
  );
}

/**
 * One row group per job: a heading row with its name and how often it runs, then a row per region.
 * The error of a row sits in a row of its own under it, so that the table keeps four columns at
 * any width; `headers` ties it to its job and region.
 */
function JobTable({ jobs, now }: { jobs: readonly JobStatus[]; now: number }) {
  const { lang, t } = usePrefs();
  const base = useId();
  const groups = useMemo(() => groupJobs(jobs), [jobs]);

  return (
    <table className={styles.table}>
      <caption className={util.visuallyHidden}>{t('collect.tableCaption')}</caption>
      <thead>
        <tr>
          <th scope="col">{t('collect.region')}</th>
          <th scope="col">{t('collect.health')}</th>
          <th scope="col">{t('collect.okAt')}</th>
          <th scope="col" className={styles.num}>
            {t('collect.count')}
          </th>
        </tr>
      </thead>
      {groups.map((group) => {
        const jobId = `${base}-${group.job}`;
        const nameKey = JOB_NAMES[group.job];
        return (
          <tbody key={group.job} data-job={group.job}>
            <tr data-group="">
              <th id={jobId} scope="rowgroup" colSpan={4} className={styles.job}>
                <span className={styles.jobName}>{nameKey ? t(nameKey) : group.job}</span>{' '}
                <span className={styles.every}>
                  {group.intervalSec > 0 ? t('collect.every', { interval: durationText(lang, group.intervalSec) }) : t('collect.onRequest')}
                </span>
              </th>
            </tr>
            {group.rows.map((row) => {
              const health = jobHealth(row, now);
              const regionId = `${jobId}-${row.region}`;
              return (
                <Fragment key={row.region}>
                  <tr data-job={row.job} data-region={row.region} data-health={health}>
                    <th id={regionId} scope="row" className={styles.region}>
                      <RegionName region={row.region} />
                    </th>
                    <td data-col="health" className={styles.health}>
                      {t(`collect.health.${health}`)}
                    </td>
                    <td data-col="okAt">
                      <Time at={row.okAt} />
                    </td>
                    <td data-col="count" className={styles.num}>
                      {row.count == null ? '-' : row.count.toLocaleString(lang)}
                    </td>
                  </tr>
                  {row.err ? (
                    <tr data-error="" data-health={health}>
                      <td colSpan={4} headers={`${jobId} ${regionId}`} className={styles.error}>
                        <span className={styles.errorLabel}>{t('collect.lastError')}</span> <Time at={row.errAt} />{' '}
                        <span className={styles.errorText}>{row.err}</span>
                      </td>
                    </tr>
                  ) : null}
                </Fragment>
              );
            })}
          </tbody>
        );
      })}
    </table>
  );
}

/** How many placement score request configurations are collected, queued and left out, and how often they are asked. */
function ScoreBlock({ scores }: { scores: ScoreRolloutStatus }) {
  const { lang, t } = usePrefs();
  const n = (value: number) => value.toLocaleString(lang);

  return (
    <Panel title={t('collect.scores')} data-panel="scores">
      {scores.total > 0 ? (
        <div
          className={styles.bar}
          role="img"
          aria-label={t('collect.scores.bar', { total: n(scores.total), active: n(scores.active), pending: n(scores.pending), skipped: n(scores.skipped) })}
        >
          {SCORE_STATES.map((state) => (scores[state] > 0 ? <span key={state} data-part={state} style={{ flexGrow: scores[state] }} /> : null))}
        </div>
      ) : null}
      <dl className={styles.facts} data-scores>
        {SCORE_STATES.map((state) => (
          <div key={state} className={styles.fact} data-part={state}>
            <dt>{t(`collect.scores.${state}`)}</dt>
            <dd data-stat={state}>{n(scores[state])}</dd>
          </div>
        ))}
        <div className={styles.fact}>
          <dt>{t('collect.scores.total')}</dt>
          <dd data-stat="total">{n(scores.total)}</dd>
        </div>
        <div className={styles.fact}>
          <dt>{t('collect.scores.interval')}</dt>
          <dd data-stat="interval">{durationText(lang, scores.intervalSec)}</dd>
        </div>
        {scores.lastLimitErrAt != null ? (
          <div className={styles.fact}>
            <dt>{t('collect.scores.lastLimitErr')}</dt>
            <dd data-stat="lastLimitErr">
              <Time at={scores.lastLimitErrAt} />
            </dd>
          </div>
        ) : null}
        {scores.gpuAllActiveAt != null ? (
          <div className={styles.fact}>
            <dt>{t('collect.scores.gpuAllActive')}</dt>
            <dd data-stat="gpuAllActive">
              <Time at={scores.gpuAllActiveAt} />
            </dd>
          </div>
        ) : null}
      </dl>
      {scores.pending > 0 ? <p className={styles.note}>{t('collect.scores.note')}</p> : null}
    </Panel>
  );
}

/**
 * The collection status: every job and region with its last success, count and error, and how
 * far the placement score request configurations have been added. A request that fails never
 * leaves an empty table: the last status stays, or the screen says that nothing loaded.
 */
export function CollectView() {
  const { t } = usePrefs();
  const now = useNow();
  const { data, error, loadedAt } = useResource<StatusResponse>(STATUS_PATH, { refreshMs: REFRESH_MS });

  if (!data) {
    return <div className={styles.view}>{error ? <LoadFailed /> : <p className={styles.quiet}>{t('status.loading')}</p>}</div>;
  }

  return (
    <div className={styles.view}>
      <div className={styles.lead}>
        {data.jobs.length > 0 ? <HealthCounts jobs={data.jobs} now={now} /> : null}
        <p className={styles.checked} data-checked>
          {t('collect.checked')} <ClockTime at={loadedAt} />
        </p>
        {error ? <LoadFailed /> : null}
      </div>
      <div className={styles.columns}>
        <Panel title={t('collect.jobs')} data-panel="jobs">
          {data.jobs.length > 0 ? <JobTable jobs={data.jobs} now={now} /> : <p className={styles.quiet}>{t('collect.noJobs')}</p>}
        </Panel>
        <ScoreBlock scores={data.scores} />
      </div>
    </div>
  );
}
