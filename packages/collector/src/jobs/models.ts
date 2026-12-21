import type { ModelArch, ModelCatalog, ModelEntry, ModelSkipReason, ModelVariant } from '@spot-monitor/shared';
import { MODEL_CATALOG_KEY, readJsonGz, writeJsonGz } from '@spot-monitor/store';
import type { Deps } from '../deps.js';
import { HfError, dtypeLabel, ggufBytes, parseArch, safetensorsBytes } from '../hf.js';
import { MODEL_CONFIG } from '../modelConfig.js';
import type { ModelConfig, ModelConfigEntry } from '../modelConfig.js';
import { errorText } from '../runJob.js';
import type { JobResult } from '../runJob.js';

/** A model that could not be read keeps its earlier value for this long. */
export const KEEP_PREVIOUS_SEC = 7 * 86400;
const SPACING_MS = 200;
/** A run stops asking this long after its start: the CronJob ends a run at 600 seconds, and a run ended there leaves no catalog and no status. */
const BUDGET_MS = 480_000;
/** This many requests in a row without an answer mean the service is not there: the rest is not asked. */
const MAX_UNANSWERED = 5;
/** A GGUF file under this many bits per parameter is not the model (the smallest quantizations are just above 2). */
const MIN_GGUF_BITS = 2;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** 401 and 404 are how Hugging Face answers for a repository that is not there. */
const reasonOf = (err: unknown): ModelSkipReason => (err instanceof HfError && (err.status === 401 || err.status === 404) ? 'not-found' : 'error');

/** An answer about the repository (it is not there, it is withheld), not about the service: the next request is worth asking. */
const answered = (err: unknown): boolean => err instanceof HfError && err.status !== 429 && err.status < 500;

const bitsOf = (bytes: number, params: number | null): number | null => (params === null ? null : Math.round(((bytes * 8) / params) * 10) / 10);

/** The entries of the catalog a run found, by repository. A stored object that is not a catalog counts as none. */
async function previousEntries(deps: Deps): Promise<Map<string, ModelEntry>> {
  const out = new Map<string, ModelEntry>();
  let stored: ModelCatalog | null = null;
  try {
    stored = await readJsonGz<ModelCatalog>(deps.objects, MODEL_CATALOG_KEY);
  } catch (err) {
    deps.log({ job: 'models', previous: 'unreadable', err: errorText(err) });
  }
  if (!stored || !Array.isArray(stored.models)) return out;
  for (const entry of stored.models) {
    if (entry && typeof entry.id === 'string' && typeof entry.fetchedAt === 'number' && Array.isArray(entry.variants)) out.set(entry.id, entry);
  }
  return out;
}

/**
 * Builds the model catalog from the Hugging Face API: parameter count, file sizes and the
 * structure values of every listed model, one request after another. A quantized or GGUF
 * repository that fails costs its own versions only. A model whose base repository fails keeps
 * its earlier value for 7 days and is left out after that. Names and labels come from the list
 * file; nothing Hugging Face wrote is stored except numbers.
 *
 * The run stops asking when its time is used up or when five requests in a row got no answer; what
 * was not asked counts as failed. A run that read nothing new writes nothing, so the catalog keeps
 * the time it was built, and fails. A run that stopped writes what it read and fails, so the
 * collection status carries the reason. Returns the number of models this run read.
 */
export async function runModels(deps: Deps, o: { config?: ModelConfig; spacingMs?: number; budgetMs?: number; clock?: () => number } = {}): Promise<JobResult> {
  const config = o.config ?? MODEL_CONFIG;
  const spacingMs = o.spacingMs ?? SPACING_MS;
  const budgetMs = o.budgetMs ?? BUDGET_MS;
  const clock = o.clock ?? Date.now;
  const startedMs = clock();
  const now = deps.now();
  const previous = await previousEntries(deps);
  const skipped: ModelCatalog['skipped'] = [];
  const state = { asked: 0, unanswered: 0, stopped: null as string | null };
  const stop = (why: string): Error => {
    if (state.stopped === null) {
      state.stopped = why;
      deps.log({ job: 'models', stopped: why });
    }
    return new Error(`not asked: ${state.stopped}`);
  };
  const spaced = async <T>(ask: () => Promise<T>): Promise<T> => {
    if (state.stopped !== null) throw stop(state.stopped);
    if (clock() - startedMs > budgetMs) throw stop(`the time of ${budgetMs / 1000} s is used up`);
    if (state.asked++ > 0 && spacingMs > 0) await sleep(spacingMs);
    try {
      const value = await ask();
      state.unanswered = 0;
      return value;
    } catch (err) {
      if (answered(err)) state.unanswered = 0;
      else if (++state.unanswered >= MAX_UNANSWERED) stop(`${state.unanswered} requests in a row got no answer`);
      throw err;
    }
  };

  const read = async (model: ModelConfigEntry): Promise<ModelEntry | ModelSkipReason> => {
    const base = await spaced(() => deps.hf.model(model.repo));
    let arch: ModelArch | null;
    try {
      arch = parseArch(await spaced(() => deps.hf.config(model.repo)));
    } catch (err) {
      // the file could not be asked for: the earlier structure is better than the estimate without one
      arch = previous.get(model.repo)?.arch ?? null;
      deps.log({ job: 'models', repo: model.repo, config: false, err: errorText(err) });
    }
    const variants: ModelVariant[] = [];
    const add = (id: string, label: string, format: ModelVariant['format'], repo: string, bytes: number) =>
      variants.push({ id, label, format, repo, bytes, bitsPerParam: bitsOf(bytes, base.params) });

    const own = safetensorsBytes(base.files);
    if (own !== null) add('orig', dtypeLabel(base.dtypes), 'safetensors', model.repo, own);

    for (const q of model.quantized ?? []) {
      try {
        const bytes = safetensorsBytes((await spaced(() => deps.hf.model(q.repo))).files);
        if (bytes === null) skipped.push({ repo: q.repo, reason: 'no-weights' });
        else add(q.id, q.label, 'safetensors', q.repo, bytes);
      } catch (err) {
        skipped.push({ repo: q.repo, reason: reasonOf(err) });
        deps.log({ job: 'models', repo: q.repo, ok: false, err: errorText(err) });
      }
    }

    if (model.gguf) {
      const repo = model.gguf.repo;
      try {
        const files = (await spaced(() => deps.hf.model(repo))).files;
        let found = 0;
        for (const quant of model.gguf.quants ?? config.ggufQuants) {
          const bytes = ggufBytes(files, quant);
          if (bytes === null) continue;
          if (base.params !== null && (bytes * 8) / base.params < MIN_GGUF_BITS) continue;
          add(`gguf-${quant.toLowerCase()}`, quant, 'gguf', repo, bytes);
          found += 1;
        }
        if (found === 0) skipped.push({ repo, reason: 'no-weights' });
      } catch (err) {
        skipped.push({ repo, reason: reasonOf(err) });
        deps.log({ job: 'models', repo, ok: false, err: errorText(err) });
      }
    }

    if (variants.length === 0) return 'no-weights';
    // the model stays with its other versions: the repository whose weights could not be counted is listed like theirs
    if (own === null) skipped.push({ repo: model.repo, reason: 'no-weights' });
    return { id: model.repo, name: model.name, params: base.params, arch, gated: base.gated, fetchedAt: now, variants };
  };

  const models: ModelEntry[] = [];
  const tally = { read: 0, kept: 0, left: 0 };
  for (const model of config.models) {
    let result: ModelEntry | ModelSkipReason;
    let err: string | null = null;
    try {
      result = await read(model);
    } catch (e) {
      result = reasonOf(e);
      err = errorText(e);
    }
    if (typeof result !== 'string') {
      models.push(result);
      tally.read += 1;
      continue;
    }
    const kept = previous.get(model.repo);
    if (kept && now - kept.fetchedAt <= KEEP_PREVIOUS_SEC) {
      models.push(kept);
      tally.kept += 1;
      deps.log({ job: 'models', repo: model.repo, ok: false, kept: true, err: err ?? result });
    } else {
      skipped.push({ repo: model.repo, reason: result });
      tally.left += 1;
      deps.log({ job: 'models', repo: model.repo, ok: false, kept: false, err: err ?? result });
    }
  }

  // a catalog of earlier values only would carry a new build time: everything that tells its age would say "fresh"
  if (tally.read === 0) throw new Error(`models: no model could be read (${tally.kept} kept from before, ${tally.left} left out)`);
  const catalog: ModelCatalog = { builtAt: now, models, skipped };
  await writeJsonGz(deps.objects, MODEL_CATALOG_KEY, catalog, { 'built-at': String(now) });
  deps.log({ job: 'models', models: models.length, versions: models.reduce((sum, m) => sum + m.variants.length, 0), skipped });
  if (state.stopped !== null) throw new Error(`models: stopped (${state.stopped}): ${tally.read} read, ${tally.kept} kept from before, ${tally.left} left out`);
  return { count: tally.read };
}
