import { useCallback, useMemo, type ReactNode } from 'react';
import { memoryNeed, REGIONS, type InstanceCatalog, type MessageKey, type RegionSnapshot } from '@spot-monitor/shared';
import { usePrefs } from '../../app/prefs.js';
import { routeLink, setQuery, useRoute } from '../../app/router.js';
import { useNow } from '../../app/time.js';
import { useMediaQuery } from '../../app/useMediaQuery.js';
import { reloadResource, useResource } from '../../app/useResource.js';
import { Time } from '../../components/Time.js';
import find from '../find/FindView.module.css';
import { COMPACT_QUERY, regionCodes, shownRegion } from '../status/filters.js';
import { CATALOG_PATH, CATALOG_REFRESH_MS, loadState, waitingFor, WAIT_MESSAGE } from '../status/regionState.js';
import { useSnapshots } from '../status/useSnapshots.js';
import { FitChart } from './FitChart.js';
import { FitMatrix } from './FitMatrix.js';
import { buildFitRows, cpuCandidateCount, cpuFindHref, cpuMemGiB, matrixRows, sortFitRows } from './fitRows.js';
import { FitTable } from './FitTable.js';
import { CUSTOM_MODEL, MODELS_PATH, MODELS_REFRESH_MS, MODELS_STALE_AFTER_SEC, modelsOf, parseGpu, resolveModel, variantQuery } from './gpuState.js';
import styles from './GpuView.module.css';
import { ModelForm } from './ModelForm.js';
import { NeedBars } from './NeedBars.js';
import { NeedLine } from './NeedLine.js';

/**
 * Every region, whichever is on screen: the index strip and the status bar of the page ask for
 * the same four snapshots, so this adds no request, and a change of region shows at once.
 */
const ALL_CODES = REGIONS.map((region) => region.code);

/** The notes under the list: what the verdict is, and what it does not look at. */
const NOTES: ReadonlyArray<[label: MessageKey, note: MessageKey]> = [
  ['gpu.note.fit.label', 'gpu.note.fit'],
  ['gpu.note.gpus.label', 'gpu.note.gpus'],
  ['gpu.note.compat.label', 'gpu.note.compat'],
];

/**
 * GPU and models: from an open-weight model and one of its versions to the GPU instance types
 * that are estimated to have the memory for it, with the Spot status of each beside the verdict.
 * The model, the version and the conditions are read from the address.
 */
export function GpuView() {
  const { lang, t } = usePrefs();
  const { query } = useRoute();
  const now = useNow();
  const state = useMemo(() => parseGpu(query), [query]);
  const compact = useMediaQuery(COMPACT_QUERY);
  const region = shownRegion(state.region, compact);
  const codes = useMemo(() => regionCodes(region), [region]);

  const catalog = useResource<InstanceCatalog>(CATALOG_PATH, { refreshMs: CATALOG_REFRESH_MS });
  const { catalog: models, state: modelsState } = modelsOf(useResource<unknown>(MODELS_PATH, { refreshMs: MODELS_REFRESH_MS }));
  const snapshots = useSnapshots(ALL_CODES);
  const loaded = useMemo(() => {
    const data: Record<string, RegionSnapshot> = {};
    for (const [code, resource] of Object.entries(snapshots)) {
      if (resource.data) data[code] = resource.data;
    }
    return data;
  }, [snapshots]);

  const resolved = useMemo(() => resolveModel(state, models), [state, models]);
  const { entry, variant, custom, input } = resolved;
  const need = useMemo(() => (input ? memoryNeed(input) : null), [input]);
  const rows = useMemo(
    () => (catalog.data && need ? sortFitRows(buildFitRows(catalog.data, loaded, need, codes), state.sort) : []),
    [catalog.data, loaded, need, codes, state.sort],
  );
  // the other view: one verdict per version of the model, or the one of a size typed by hand
  const versions = useMemo(() => {
    if (entry) {
      return entry.variants.map((v) => ({ id: v.id, label: v.label, need: memoryNeed({ bytes: v.bytes, arch: entry.arch, context: state.context, concurrency: state.concurrency }) }));
    }
    return need ? [{ id: CUSTOM_MODEL, label: t('gpu.model.custom'), need }] : [];
  }, [entry, need, state.context, state.concurrency, t]);
  const chooseVersion = useCallback(
    (id: string) => {
      if (entry) setQuery(variantQuery(entry, id));
    },
    [entry],
  );
  const matrix = useMemo(
    () => (catalog.data && state.view === 'matrix' ? matrixRows(catalog.data, versions.map((v) => v.need), codes) : []),
    [catalog.data, state.view, versions, codes],
  );

  const catalogState = loadState(catalog);
  if (catalogState === 'failed') {
    return (
      <div className={`${find.view} ${styles.view}`} data-view="gpu">
        <p className={find.message} role="alert">
          {t('error.loadFailed')}{' '}
          <button type="button" className={find.link} onClick={() => reloadResource(CATALOG_PATH)}>
            {t('error.retry')}
          </button>
        </p>
      </div>
    );
  }
  // the model catalog decides what the form offers: the form waits for its answer, whatever it is
  if (catalogState !== 'ready' || !catalog.data || modelsState === 'loading') {
    return (
      <div className={`${find.view} ${styles.view}`} data-view="gpu">
        <p className={find.message} role="status">
          {t(catalogState === 'notReady' ? 'status.notReady' : 'status.loading')}
        </p>
      </div>
    );
  }

  const wanted = REGIONS.filter((info) => codes.includes(info.code));
  const states = wanted.map((info) => loadState(snapshots[info.code]));
  // the count is of a list that is complete: not while a region can still add types, or while none answered
  const waiting = waitingFor(states);
  const missing = wanted.flatMap((info, i) => {
    const regionState = states[i];
    return regionState === 'failed' || regionState === 'notReady' ? [{ info, state: regionState }] : [];
  });
  const fits = rows.reduce((n, row) => n + (row.fit?.verdict === 'ok' ? 1 : 0), 0);
  const count = waiting !== null || !need ? '' : t('gpu.count', { n: rows.length.toLocaleString(lang), ok: fits.toLocaleString(lang) });
  const waitText = waiting === null ? null : t(WAIT_MESSAGE[waiting]);

  // what the screen has to say about the model catalog and the chosen model, one line each
  const lines: ReactNode[] = [];
  if (modelsState === 'notReady') {
    lines.push(
      <li key="models" data-models-state="notReady">
        {t('gpu.models.notReady')}
      </li>,
    );
  } else if (modelsState === 'failed') {
    lines.push(
      <li key="models" data-models-state="failed">
        {t('gpu.models.failed')}{' '}
        <button type="button" className={find.link} onClick={() => reloadResource(MODELS_PATH)}>
          {t('error.retry')}
        </button>
      </li>,
    );
  } else if (models && now - models.builtAt > MODELS_STALE_AFTER_SEC) {
    lines.push(
      <li key="models" data-models-state="stale">
        {t('gpu.models.stale')} <Time at={models.builtAt} />
      </li>,
    );
  }
  if (entry && !entry.arch) {
    lines.push(
      <li key="noArch" data-model-note="noArch">
        {t('gpu.note.noArch')}
      </li>,
    );
  }
  if (entry?.gated) {
    lines.push(
      <li key="gated" data-model-note="gated">
        {t('gpu.note.gated')}
      </li>,
    );
  }
  if (custom && need) {
    lines.push(
      <li key="custom" data-model-note="custom">
        {t('gpu.note.custom')}
      </li>,
    );
  }
  const maxContext = entry?.arch?.maxContext ?? null;
  if (maxContext != null && state.context > maxContext) {
    lines.push(
      <li key="overContext" data-model-note="overContext">
        {t('gpu.note.overContext', { ctx: state.context.toLocaleString(lang), max: maxContext.toLocaleString(lang) })}
      </li>,
    );
  }

  // a GGUF version also runs without a GPU: how many plain types have the memory, once the regions answered
  const cpuHref = need && variant?.format === 'gguf' && waiting === null ? cpuFindHref(need, region) : null;
  const skipped = models?.skipped.length ?? 0;

  return (
    <div className={`${find.view} ${styles.view}`} data-view="gpu">
      <ModelForm state={state} models={models} resolved={resolved} region={region} compact={compact} count={count} />
      {lines.length > 0 ? <ul className={styles.lines}>{lines}</ul> : null}
      {need && input ? (
        <NeedLine need={need} input={input} fetchedAt={entry?.fetchedAt ?? null} />
      ) : custom ? (
        <p className={styles.needHint} data-need-hint="">
          {t('gpu.need.enter')}
        </p>
      ) : null}
      {entry && variant ? <NeedBars model={entry.name} versions={versions} selected={variant.id} catalog={catalog.data} codes={codes} onSelect={chooseVersion} /> : null}
      {need && missing.length > 0 ? (
        <ul className={find.missing} data-missing="">
          {missing.map(({ info, state: regionState }) => (
            <li key={info.code}>
              <span className={find.code}>{info.short.toUpperCase()}</span> {t(WAIT_MESSAGE[regionState])}
            </li>
          ))}
        </ul>
      ) : null}
      {need ? (
        state.view === 'matrix' ? (
          <FitMatrix variants={versions} rows={matrix} region={region} compact={compact} emptyText={t('gpu.empty')} />
        ) : (
          <FitTable rows={rows} regions={wanted} region={region} compact={compact} empty={waitText === null ? { text: t('gpu.empty'), waiting: false } : { text: waitText, waiting: true }} />
        )
      ) : null}
      {need && cpuHref ? (
        <p className={styles.cpu} data-cpu="">
          {t('gpu.cpu', { mem: (cpuMemGiB(need) ?? 0).toLocaleString(lang), n: cpuCandidateCount(catalog.data, loaded, need, codes).toLocaleString(lang) })}{' '}
          <a data-to-find="" {...routeLink(cpuHref)}>
            {t('gpu.cpu.toFind')}
          </a>
        </p>
      ) : null}
      {need ? <FitChart rows={rows} need={need} waitText={waitText} /> : null}
      <dl className={find.notes} data-notes="">
        {NOTES.map(([label, note]) => (
          <div key={label} className={find.note}>
            <dt>{t(label)}</dt>
            <dd>{t(note)}</dd>
          </div>
        ))}
        {skipped > 0 ? (
          <div className={find.note} data-skipped="">
            <dt>{t('gpu.note.skipped.label')}</dt>
            <dd>{t('gpu.note.skipped', { n: skipped.toLocaleString(lang) })}</dd>
          </div>
        ) : null}
      </dl>
    </div>
  );
}
