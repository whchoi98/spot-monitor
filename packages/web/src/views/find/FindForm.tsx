import { useId, useState } from 'react';
import { REGIONS, SURVIVAL_HOURS } from '@spot-monitor/shared';
import { usePrefs } from '../../app/prefs.js';
import { setQuery } from '../../app/router.js';
import { Segmented } from '../../components/Segmented.js';
import util from '../../styles/util.module.css';
import { RangeField, TEXT, useTyped } from '../status/FilterBar.js';
import ctl from '../status/FilterBar.module.css';
import { ARCHS, BAND_LIMITS, DEFAULT_FIND, FIND_SORTS, findToQuery, typedNumber, type FindFilters } from './finder.js';
import styles from './FindView.module.css';
import { hoursText } from './labels.js';

const SCORES = Array.from({ length: 10 }, (_, i) => i + 1);
/**
 * The address values the reset clears. The kind of instance stays: it decides what the list is
 * about, as on the status screen. So does the selection.
 */
const CONDITION_NAMES = ['vcpu', 'mem', 'gmem', 'arch', 'regions', 'int', 'score', 'hours', 'cap', 'sort'] as const;

interface NumberFieldProps {
  name: 'gmem' | 'cap';
  /** the text of the value in effect */
  current: string;
  label: string;
  hint?: string;
  /** read aloud in place of the label, where the label alone does not say which end the number is */
  spoken?: string;
  problem: string;
  /** what the address gets for a value; without it, the value itself */
  write?(value: string): string | null;
}

function NumberField({ name, current, label, hint, spoken, problem, write }: NumberFieldProps) {
  const { draft, change, invalid } = useTyped(name, current, TEXT, (text) => typedNumber(name, text), write);
  const inputId = useId();
  const problemId = useId();
  return (
    <div className={ctl.field}>
      <label className={ctl.label} htmlFor={inputId}>
        {label}
      </label>
      <input
        id={inputId}
        className={`${ctl.input} ${ctl.narrow} ${styles.number}`}
        type="text"
        inputMode="numeric"
        value={draft}
        placeholder={hint}
        autoComplete="off"
        aria-label={spoken}
        aria-invalid={invalid ? 'true' : undefined}
        aria-describedby={invalid ? problemId : undefined}
        onChange={(event) => change(event.target.value)}
      />
      {invalid ? (
        <span id={problemId} className={ctl.problem}>
          {problem}
        </span>
      ) : null}
    </div>
  );
}

export interface FindFormProps {
  filters: FindFilters;
  /** candidates fit the other conditions and none of them has a collected score */
  scoreless: boolean;
  /** how many candidates there are, in words; '' while the list is not complete */
  count: string;
}

/**
 * What is needed, as conditions: every control writes its own value to the address, where the
 * screen reads them from. A choice adds a history entry; typing does not.
 */
export function FindForm({ filters, scoreless, count }: FindFormProps) {
  const { lang, t } = usePrefs();
  // a reset starts the typed fields over, whatever was still waiting to be written
  const [resets, setResets] = useState(0);
  const regionsId = useId();
  const reasonId = useId();
  const query = findToQuery(filters);
  const changed = CONDITION_NAMES.some((name) => query[name] != null);
  const gpu = filters.mode === 'gpu';
  const problem = t('filter.notApplied');

  const reset = (): void => {
    setResets((n) => n + 1);
    setQuery(Object.fromEntries(CONDITION_NAMES.map((name) => [name, null])));
  };

  // the GPU memory is asked for in GPU mode only, so it leaves the address with that mode
  const chooseMode = (mode: FindFilters['mode']): void => setQuery({ mode: mode === DEFAULT_FIND.mode ? null : mode, ...(mode === 'gpu' ? {} : { gmem: null }) });

  const toggleRegion = (short: string): void => {
    const next = REGIONS.filter((region) => filters.regions.includes(region.short) !== (region.short === short)).map((region) => region.short);
    // every region is the same as no choice
    setQuery({ regions: next.length === 0 || next.length === REGIONS.length ? null : next.join(',') });
  };

  // a score condition that is already in effect stays on, so that it can be taken away
  const scoreOff = scoreless && filters.minScore == null;
  const scoreSortOff = scoreless && filters.sort !== 'score';

  return (
    <form className={styles.form} role="search" aria-label={t('find.form')} onSubmit={(event) => event.preventDefault()}>
      <div className={styles.fields}>
        <Segmented
          legend={t('filter.mode.label')}
          name="mode"
          value={filters.mode}
          options={[
            { value: 'general', label: t('filter.mode.general') },
            { value: 'gpu', label: t('filter.mode.gpu') },
          ]}
          onChange={chooseMode}
        />
        <RangeField key={`vcpu${resets}`} name="vcpu" current={query['vcpu'] ?? ''} label={t('col.vcpu')} min={t('filter.min')} max={t('filter.max')} problem={problem} />
        <RangeField key={`mem${resets}`} name="mem" current={query['mem'] ?? ''} label={t('col.mem')} min={t('filter.min')} max={t('filter.max')} problem={problem} />
        {gpu ? (
          <NumberField
            key={`gmem${resets}`}
            name="gmem"
            current={query['gmem'] ?? ''}
            label={t('find.gpuMem')}
            hint={t('filter.min')}
            spoken={`${t('find.gpuMem')} ${t('filter.min')}`}
            problem={problem}
          />
        ) : null}

        <label className={ctl.field}>
          <span className={ctl.label}>{t('detail.arch')}</span>
          <select className={ctl.select} name="arch" value={filters.arch} onChange={(event) => setQuery({ arch: event.target.value === 'any' ? null : event.target.value })}>
            <option value="any">{t('filter.any')}</option>
            {ARCHS.map((arch) => (
              <option key={arch} value={arch}>
                {arch}
              </option>
            ))}
          </select>
        </label>

        <div className={ctl.field} role="group" aria-labelledby={regionsId}>
          <span id={regionsId} className={ctl.label}>
            {t('filter.regions')}
          </span>
          <span className={styles.checks}>
            <label className={styles.check}>
              <input className={styles.checkInput} type="checkbox" name="regions" value="" checked={filters.regions.length === 0} onChange={() => setQuery({ regions: null })} />
              <span className={styles.checkFace}>{t('filter.any')}</span>
            </label>
            {REGIONS.map((region) => (
              <label key={region.short} className={styles.check} title={region[lang]}>
                <input
                  className={styles.checkInput}
                  type="checkbox"
                  name="regions"
                  value={region.short}
                  checked={filters.regions.includes(region.short)}
                  onChange={() => toggleRegion(region.short)}
                />
                <span className={styles.checkFace}>
                  {region.short.toUpperCase()}
                  <span className={util.visuallyHidden}> {region[lang]}</span>
                </span>
              </label>
            ))}
          </span>
        </div>

        <label className={ctl.field}>
          <span className={ctl.label}>{t('detail.interruption')}</span>
          <select className={ctl.select} name="int" value={filters.maxBand == null ? '' : String(BAND_LIMITS[filters.maxBand])} onChange={(event) => setQuery({ int: event.target.value || null })}>
            <option value="">{t('filter.any')}</option>
            {BAND_LIMITS.map((limit, band) => (
              <option key={limit} value={limit}>
                {t(band === 0 ? 'find.intBelow' : 'find.intUpTo', { n: limit })}
              </option>
            ))}
          </select>
        </label>

        <label className={ctl.field}>
          <span className={ctl.label}>{t('find.minScore')}</span>
          <select
            className={ctl.select}
            name="score"
            value={filters.minScore ?? ''}
            disabled={scoreOff}
            aria-describedby={scoreless ? reasonId : undefined}
            onChange={(event) => setQuery({ score: event.target.value || null })}
          >
            <option value="">{t('filter.any')}</option>
            {SCORES.map((n) => (
              <option key={n} value={n}>
                {t('filter.atLeast', { n })}
              </option>
            ))}
          </select>
        </label>

        <label className={ctl.field}>
          <span className={ctl.label}>{t('find.hours')}</span>
          <select className={ctl.select} name="hours" value={filters.hours} onChange={(event) => setQuery({ hours: event.target.value === String(DEFAULT_FIND.hours) ? null : event.target.value })}>
            {SURVIVAL_HOURS.map((hours) => (
              <option key={hours} value={hours}>
                {hoursText(t, hours)}
              </option>
            ))}
          </select>
        </label>

        <NumberField
          key={`cap${resets}`}
          name="cap"
          current={String(filters.cap)}
          label={t('find.cap')}
          problem={problem}
          write={(value) => (value === '' || value === String(DEFAULT_FIND.cap) ? null : value)}
        />

        <label className={ctl.field}>
          <span className={ctl.label}>{t('find.sort')}</span>
          <select className={ctl.select} name="sort" value={filters.sort} onChange={(event) => setQuery({ sort: event.target.value === DEFAULT_FIND.sort ? null : event.target.value })}>
            {FIND_SORTS.map((sort) => (
              <option key={sort} value={sort} disabled={sort === 'score' && scoreSortOff}>
                {t(`find.sort.${sort}`)}
              </option>
            ))}
          </select>
        </label>

        {changed ? (
          <button type="button" className={ctl.reset} onClick={reset}>
            {t('find.reset')}
          </button>
        ) : null}

        <p className={`${ctl.count} ${ctl.countLong}`} role="status" data-count="">
          {count}
        </p>
      </div>
      {scoreless ? (
        <p id={reasonId} className={styles.reason} data-no-scores="">
          {t('find.noScores')}
        </p>
      ) : null}
    </form>
  );
}
