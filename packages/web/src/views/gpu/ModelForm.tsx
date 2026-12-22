import { useId, useMemo } from 'react';
import { FIT, REGIONS, type ModelCatalog } from '@spot-monitor/shared';
import { usePrefs } from '../../app/prefs.js';
import { setQuery } from '../../app/router.js';
import { Segmented, type SegmentedOption } from '../../components/Segmented.js';
import find from '../find/FindView.module.css';
import { TEXT, useTyped } from '../status/FilterBar.js';
import ctl from '../status/FilterBar.module.css';
import { ALL_REGIONS } from '../status/filters.js';
import { CUSTOM_MODEL, DEFAULT_GPU, GPU_SORTS, typedGpuNumber, variantQuery, type GpuState, type ResolvedModel } from './gpuState.js';
import styles from './GpuView.module.css';

const byName = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

interface NumberFieldProps {
  name: 'ctx' | 'conc' | 'params' | 'bits';
  /** the text of the value in effect; '' for none */
  current: string;
  label: string;
  problem: string;
  /** the class that sets the width of the field */
  width: string | undefined;
  decimal?: boolean;
  /** the value the address leaves out */
  fallback?: string;
  /** runs before a typed text is taken */
  before?(): void;
}

function NumberField({ name, current, label, problem, width, decimal = false, fallback, before }: NumberFieldProps) {
  const { draft, change, invalid } = useTyped(
    name,
    current,
    TEXT,
    (text) => typedGpuNumber(name, text),
    (value) => (value === '' || value === fallback ? null : value),
  );
  const inputId = useId();
  const problemId = useId();
  return (
    <div className={ctl.field}>
      <label className={ctl.label} htmlFor={inputId}>
        {label}
      </label>
      <input
        id={inputId}
        name={name}
        className={`${ctl.input} ${width ?? ''}`}
        type="text"
        inputMode={decimal ? 'decimal' : 'numeric'}
        value={draft}
        autoComplete="off"
        aria-invalid={invalid ? 'true' : undefined}
        aria-describedby={invalid ? problemId : undefined}
        onChange={(event) => {
          before?.();
          change(event.target.value);
        }}
      />
      {invalid ? (
        <span id={problemId} className={ctl.problem}>
          {problem}
        </span>
      ) : null}
    </div>
  );
}

export interface ModelFormProps {
  state: GpuState;
  models: ModelCatalog | null;
  resolved: ResolvedModel;
  /** the region on screen: a short code, or 'all' */
  region: string;
  /** narrow screen: one region at a time */
  compact: boolean;
  /** how many GPU types the list has and how many fit, in words; '' while the list is not complete */
  count: string;
}

/**
 * What to serve (the model, its quantization, the context and the number of requests at once) and
 * how to list the GPU types (the region, the view, the order). Every control writes its own value
 * to the address: a choice adds a history entry, typing does not.
 */
export function ModelForm({ state, models, resolved, region, compact, count }: ModelFormProps) {
  const { lang, t } = usePrefs();
  const problem = t('filter.notApplied');
  const listed = useMemo(() => [...(models?.models ?? [])].sort((a, b) => byName.compare(a.name, b.name)), [models]);
  const { entry, variant, custom } = resolved;

  // a version belongs to its model, and a typed size to no model of the catalog
  const chooseModel = (model: string): void => setQuery({ model, q: null, ...(model === CUSTOM_MODEL ? {} : { params: null, bits: null }) });
  // a typed size is of a model typed by hand: the address says so from the first key
  const typeSize = (): void => {
    if (state.model !== CUSTOM_MODEL) setQuery({ model: CUSTOM_MODEL, q: null }, { replace: true });
  };

  const regionOptions: Array<SegmentedOption<string>> = REGIONS.map((r) => ({
    value: r.short,
    label: `${r.short.toUpperCase()} ${r[lang]}`,
    face: r.short.toUpperCase(),
  }));
  if (!compact) regionOptions.unshift({ value: ALL_REGIONS, label: t('tools.allRegions'), face: t('tools.all') });

  return (
    <form className={find.form} role="search" aria-label={t('gpu.form')} onSubmit={(event) => event.preventDefault()}>
      <div className={find.fields}>
        <label className={ctl.field}>
          <span className={ctl.label}>{t('gpu.model')}</span>
          <select className={`${ctl.select} ${styles.model}`} name="model" value={custom ? CUSTOM_MODEL : (entry?.id ?? CUSTOM_MODEL)} onChange={(event) => chooseModel(event.target.value)}>
            {listed.map((model) => (
              <option key={model.id} value={model.id}>
                {model.name}
              </option>
            ))}
            <option value={CUSTOM_MODEL}>{t('gpu.model.custom')}</option>
          </select>
        </label>

        {entry && variant ? (
          <div className={styles.group}>
            {/* the group of options carries the same name for a screen reader */}
            <span className={ctl.label} aria-hidden="true">
              {t('gpu.variant')}
            </span>
            <Segmented
              legend={t('gpu.variant')}
              name="q"
              value={variant.id}
              options={entry.variants.map((v) => ({ value: v.id, label: v.label }))}
              onChange={(id) => setQuery(variantQuery(entry, id))}
            />
          </div>
        ) : null}

        {custom ? (
          <>
            <NumberField
              name="params"
              current={state.paramsB == null ? '' : String(state.paramsB)}
              label={t('gpu.params')}
              problem={problem}
              width={styles.short}
              decimal
              before={typeSize}
            />
            <NumberField name="bits" current={state.bits == null ? '' : String(state.bits)} label={t('gpu.bits')} problem={problem} width={styles.short} decimal before={typeSize} />
          </>
        ) : null}

        <NumberField name="ctx" current={String(state.context)} label={t('gpu.context')} problem={problem} width={styles.context} fallback={String(FIT.defaultContext)} />
        <NumberField name="conc" current={String(state.concurrency)} label={t('gpu.concurrency')} problem={problem} width={styles.short} fallback={String(FIT.defaultConcurrency)} />
      </div>

      <div className={find.fields}>
        <Segmented
          legend={t('tools.region')}
          name="region"
          value={region}
          options={regionOptions}
          onChange={(value) => setQuery({ region: value === DEFAULT_GPU.region ? null : value })}
        />
        <Segmented<GpuState['view']>
          legend={t('gpu.view.label')}
          name="view"
          value={state.view}
          options={[
            { value: 'table', label: t('gpu.view.table') },
            { value: 'matrix', label: t('gpu.view.matrix') },
          ]}
          onChange={(view) => setQuery({ view: view === DEFAULT_GPU.view ? null : view })}
        />
        {state.view === 'table' ? (
          <label className={ctl.field}>
            <span className={ctl.label}>{t('find.sort')}</span>
            <select className={ctl.select} name="sort" value={state.sort} onChange={(event) => setQuery({ sort: event.target.value === DEFAULT_GPU.sort ? null : event.target.value })}>
              {GPU_SORTS.map((sort) => (
                <option key={sort} value={sort}>
                  {t(`gpu.sort.${sort}`)}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <p className={`${ctl.count} ${ctl.countLong}`} role="status" data-count="">
          {count}
        </p>
      </div>
    </form>
  );
}
