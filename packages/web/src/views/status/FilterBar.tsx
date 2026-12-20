import { useEffect, useId, useRef, useState } from 'react';
import { usePrefs } from '../../app/prefs.js';
import { setQuery } from '../../app/router.js';
import { ChevronIcon } from '../../components/icons.js';
import styles from './FilterBar.module.css';
import { filtersToQuery, parseFilters, type Filters } from './filters.js';

/** how long after the last key a typed value goes to the address */
const TYPING_PAUSE_MS = 250;
const SCORES = Array.from({ length: 10 }, (_, i) => i + 1);
/** the address values the reset clears; what the tools row chooses, the sort and the open type are not among them */
const FILTER_NAMES = ['family', 'vcpu', 'mem', 'score', 'q'] as const;

type TypedName = 'family' | 'q' | 'vcpu' | 'mem';

/** What a typed text becomes in the address: '' when it is empty or cannot be used. */
function addressValue(name: TypedName, text: string): string {
  return filtersToQuery(parseFilters(new URLSearchParams([[name, text]])))[name] ?? '';
}

export interface Kind<D> {
  toDraft(value: string): D;
  toText(draft: D): string;
  blank(draft: D): boolean;
}

export const TEXT: Kind<string> = { toDraft: (value) => value, toText: (draft) => draft, blank: (draft) => draft.trim() === '' };

interface RangeDraft {
  min: string;
  max: string;
}

const RANGE: Kind<RangeDraft> = {
  toDraft(value) {
    const [min = '', max = ''] = value.split('-');
    return { min, max };
  },
  toText: (draft) => `${draft.min.trim()}-${draft.max.trim()}`,
  blank: (draft) => draft.min.trim() === '' && draft.max.trim() === '',
};

/**
 * A value the user types. The field shows the text as typed; the address gets its normalized
 * value a moment after the typing stops, without a history entry per key. When the address
 * changes from elsewhere (a step back, a reset), the field shows the value of the address.
 *
 * `normalize` says what a text means ('' when it is empty or cannot be used) and `write` what the
 * address gets for it; without them the value is one of the status filters. Another screen passes
 * its own, as the finder does for its numbers.
 */
export function useTyped<D>(
  name: string,
  current: string,
  kind: Kind<D>,
  normalize: (text: string) => string = (text) => addressValue(name as TypedName, text),
  write: (value: string) => string | null = (value) => value || null,
): { draft: D; change(next: D): void; invalid: boolean } {
  const [draft, setDraft] = useState(() => kind.toDraft(current));
  const latest = useRef(draft);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    // while a key is waiting to be written the text is the user's; otherwise the address decides
    if (timer.current != null || normalize(kind.toText(latest.current)) === current) return;
    latest.current = kind.toDraft(current);
    setDraft(latest.current);
  }, [name, current, kind]);

  useEffect(
    () => () => {
      if (timer.current != null) clearTimeout(timer.current);
    },
    [],
  );

  const change = (next: D): void => {
    latest.current = next;
    setDraft(next);
    if (timer.current != null) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = null;
      // only this value: a choice made during the pause stays as it is
      setQuery({ [name]: write(normalize(kind.toText(latest.current))) }, { replace: true });
    }, TYPING_PAUSE_MS);
  };

  return { draft, change, invalid: !kind.blank(draft) && normalize(kind.toText(draft)) === '' };
}

interface TextFieldProps {
  name: 'family' | 'q';
  current: string;
  label: string;
  hint: string;
  problem: string;
  /** suggestions offered while typing */
  options?: string[];
  wide?: boolean;
}

function TextField({ name, current, label, hint, problem, options, wide = false }: TextFieldProps) {
  const { draft, change, invalid } = useTyped(name, current, TEXT);
  const inputId = useId();
  const listId = useId();
  const problemId = useId();
  return (
    // the note about a value that is not applied sits outside the label, so the field keeps its name
    <div className={styles.field}>
      <label className={styles.label} htmlFor={inputId}>
        {label}
      </label>
      <input
        id={inputId}
        className={`${styles.input} ${wide ? styles.wide : styles.medium}`}
        type="text"
        value={draft}
        placeholder={hint}
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        list={options ? listId : undefined}
        aria-invalid={invalid ? 'true' : undefined}
        aria-describedby={invalid ? problemId : undefined}
        onChange={(event) => change(event.target.value)}
      />
      {options ? (
        <datalist id={listId}>
          {options.map((option) => (
            <option key={option} value={option} />
          ))}
        </datalist>
      ) : null}
      {invalid ? (
        <span id={problemId} className={styles.problem}>
          {problem}
        </span>
      ) : null}
    </div>
  );
}

interface RangeFieldProps {
  name: 'vcpu' | 'mem';
  current: string;
  label: string;
  min: string;
  max: string;
  problem: string;
}

/** The two ends of a range of sizes. The finder uses it as well: both screens write `vcpu` and `mem` the same way. */
export function RangeField({ name, current, label, min, max, problem }: RangeFieldProps) {
  const { draft, change, invalid } = useTyped(name, current, RANGE);
  const labelId = useId();
  const problemId = useId();
  const end = (which: 'min' | 'max', placeholder: string) => (
    <input
      className={`${styles.input} ${styles.narrow}`}
      type="text"
      inputMode="decimal"
      value={draft[which]}
      placeholder={placeholder}
      autoComplete="off"
      aria-label={`${label} ${placeholder}`}
      aria-invalid={invalid ? 'true' : undefined}
      aria-describedby={invalid ? problemId : undefined}
      onChange={(event) => change({ ...draft, [which]: event.target.value })}
    />
  );
  return (
    <div className={styles.field} role="group" aria-labelledby={labelId}>
      <span id={labelId} className={styles.label}>
        {label}
      </span>
      {end('min', min)}
      <span className={styles.to} aria-hidden="true">
        ~
      </span>
      {end('max', max)}
      {invalid ? (
        <span id={problemId} className={styles.problem}>
          {problem}
        </span>
      ) : null}
    </div>
  );
}

export interface FilterBarProps {
  filters: Filters;
  /** families of the mode on screen, offered while typing a family */
  families: string[];
  /** how many types the filters leave; null while the data is loading */
  count: number | null;
  /** narrow screen: the fields fold away */
  compact?: boolean;
  /** no type of the kind on screen has a collected score in the regions on screen */
  scoreless?: boolean;
}

/**
 * The filters of the list of types: family, size, score and name. Every control writes its own
 * value to the address, which is where the screen reads the filters from: a choice adds a history
 * entry, typing does not. The region, the kind of instance and the period are in the tools row.
 */
export function FilterBar({ filters, families, count, compact = false, scoreless = false }: FilterBarProps) {
  const { lang, t } = usePrefs();
  const reasonId = useId();
  // a reset starts the typed fields over, whatever was still waiting to be written
  const [resets, setResets] = useState(0);
  const query = filtersToQuery(filters);
  const filtered = FILTER_NAMES.some((name) => query[name] != null);
  // folded on a narrow screen, unless the address arrives with one of them set
  const [detailsOpen, setDetailsOpen] = useState(filtered);

  const reset = (): void => {
    setResets((n) => n + 1);
    setQuery(Object.fromEntries(FILTER_NAMES.map((name) => [name, null])));
  };

  const problem = t('filter.notApplied');

  const details = (
    <>
      <TextField
        key={`family${resets}`}
        name="family"
        current={query['family'] ?? ''}
        label={t('filter.family')}
        hint={t('filter.familyHint')}
        problem={problem}
        options={families}
      />
      <RangeField key={`vcpu${resets}`} name="vcpu" current={query['vcpu'] ?? ''} label={t('col.vcpu')} min={t('filter.min')} max={t('filter.max')} problem={problem} />
      <RangeField key={`mem${resets}`} name="mem" current={query['mem'] ?? ''} label={t('col.mem')} min={t('filter.min')} max={t('filter.max')} problem={problem} />

      <label className={styles.field}>
        <span className={styles.label}>{t('filter.minScore')}</span>
        {/* a score that is already asked for stays on, so that it can be taken away */}
        <select
          className={styles.select}
          value={filters.minScore ?? ''}
          disabled={scoreless && filters.minScore == null}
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
      {scoreless ? (
        <span id={reasonId} className={styles.reason} data-no-scores="">
          {t('filter.noScores')}
        </span>
      ) : null}

      <TextField key={`q${resets}`} name="q" current={query['q'] ?? ''} label={t('filter.q')} hint={t('filter.qHint')} problem={problem} wide />
    </>
  );

  return (
    <form className={styles.bar} role="search" aria-label={t('filter.label')} onSubmit={(event) => event.preventDefault()}>
      {compact ? (
        <details className={styles.more} open={detailsOpen} onToggle={(event) => setDetailsOpen(event.currentTarget.open)}>
          <summary className={styles.moreSummary}>
            <span className={styles.chevron}>
              <ChevronIcon />
            </span>
            {t('filter.more')}
          </summary>
          <div className={styles.moreFields}>{details}</div>
        </details>
      ) : (
        details
      )}

      {filtered ? (
        <button type="button" className={styles.reset} onClick={reset}>
          {t('filter.reset')}
        </button>
      ) : null}

      <p className={styles.count} role="status">
        {count == null ? '' : t('filter.resultCount', { n: count.toLocaleString(lang) })}
      </p>
    </form>
  );
}
