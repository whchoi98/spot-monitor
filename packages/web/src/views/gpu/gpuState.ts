import { FIT, customBytes, isModelCatalog, type FitInput, type ModelCatalog, type ModelEntry, type ModelVariant } from '@spot-monitor/shared';
import type { Resource } from '../../app/useResource.js';
import { DEFAULT_FILTERS, parseRegion } from '../status/filters.js';
import { loadState, type LoadState } from '../status/regionState.js';

// The GPU screen starts from a model: pick an open-weight model and one of its versions, and the
// screen lists the GPU instance types with an estimate of whether the version fits.

export const MODELS_PATH = '/api/catalog/models';
/** The model catalog is collected once a day. */
export const MODELS_REFRESH_MS = 60 * 60_000;
/** It is marked as delayed after three runs. */
export const MODELS_STALE_AFTER_SEC = 3 * 86400;

/**
 * The model catalog of an answer and what a screen has to say about it. An answer that loaded but
 * is not a catalog (written by another version of the job, or damaged) counts as one that did not
 * load: the screen says so, and a size typed by hand still works.
 */
export function modelsOf(resource: Resource<unknown>): { catalog: ModelCatalog | null; state: LoadState } {
  const state = loadState(resource);
  if (state !== 'ready') return { catalog: null, state };
  return isModelCatalog(resource.data) ? { catalog: resource.data, state } : { catalog: null, state: 'failed' };
}

/** The value of `model` for a model that is not in the catalog: its size is typed by hand. */
export const CUSTOM_MODEL = 'custom';

export const GPU_SORTS = ['fit', 'price', 'headroom', 'gpuMem', 'type'] as const;
export type GpuSort = (typeof GPU_SORTS)[number];

/** The bounds of a model typed by hand: billions of parameters and bits per parameter. */
export const CUSTOM = { minParamsB: 0.01, maxParamsB: 2000, minBits: 1, maxBits: 64 } as const;

/**
 * What the GPU screen shows, as kept in the address: model (a repository id or 'custom'), q (the
 * version), ctx, conc, view (matrix), sort, region (a short code or 'all'), params and bits (read
 * for 'custom' only).
 */
export interface GpuState {
  /** null for the first model of the catalog */
  model: string | null;
  /** null for the first version of the model */
  variant: string | null;
  /** tokens */
  context: number;
  /** requests served at the same time */
  concurrency: number;
  view: 'table' | 'matrix';
  sort: GpuSort;
  region: string;
  /** billions of parameters of a model typed by hand */
  paramsB: number | null;
  /** bits per parameter of a model typed by hand */
  bits: number | null;
}

export const DEFAULT_GPU: GpuState = {
  model: null, variant: null, context: FIT.defaultContext, concurrency: FIT.defaultConcurrency, view: 'table', sort: 'fit', region: DEFAULT_FILTERS.region,
  paramsB: null, bits: null,
};

const REPO = /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}\/[A-Za-z0-9._-]{1,96}$/;
const VARIANT = /^[a-z0-9_-]{1,40}$/;

function wholeNumber(text: string | null, min: number, max: number): number | null {
  if (text == null || !/^\d{1,7}$/.test(text)) return null;
  const n = Number(text);
  return n >= min && n <= max ? n : null;
}

function decimal(text: string | null, min: number, max: number): number | null {
  if (text == null || !/^\d{1,4}(?:\.\d{1,3})?$/.test(text)) return null;
  const n = Number(text);
  return n >= min && n <= max ? n : null;
}

/** What a typed number of the form means in the address: the number as the address writes it, or '' when it is empty or cannot be used. */
export function typedGpuNumber(name: 'ctx' | 'conc' | 'params' | 'bits', text: string): string {
  const clean = text.trim();
  const n =
    name === 'ctx' ? wholeNumber(clean, FIT.minContext, FIT.maxContext)
    : name === 'conc' ? wholeNumber(clean, 1, FIT.maxConcurrency)
    : name === 'params' ? decimal(clean, CUSTOM.minParamsB, CUSTOM.maxParamsB)
    : decimal(clean, CUSTOM.minBits, CUSTOM.maxBits);
  return n == null ? '' : String(n);
}

/** Reads the screen's values from the address. A value that is not valid gives the default of its field. */
export function parseGpu(query: URLSearchParams): GpuState {
  const model = query.get('model');
  const custom = model === CUSTOM_MODEL;
  const variant = query.get('q');
  const sort = query.get('sort');
  return {
    model: custom || (model != null && REPO.test(model)) ? model : null,
    variant: !custom && variant != null && VARIANT.test(variant) ? variant : null,
    context: wholeNumber(query.get('ctx'), FIT.minContext, FIT.maxContext) ?? DEFAULT_GPU.context,
    concurrency: wholeNumber(query.get('conc'), 1, FIT.maxConcurrency) ?? DEFAULT_GPU.concurrency,
    view: query.get('view') === 'matrix' ? 'matrix' : 'table',
    sort: (GPU_SORTS as readonly string[]).includes(sort ?? '') ? (sort as GpuSort) : DEFAULT_GPU.sort,
    region: parseRegion(query.get('region')),
    paramsB: custom ? decimal(query.get('params'), CUSTOM.minParamsB, CUSTOM.maxParamsB) : null,
    bits: custom ? decimal(query.get('bits'), CUSTOM.minBits, CUSTOM.maxBits) : null,
  };
}

/** The address values of the screen: a patch for setQuery, with null for every value that equals its default. */
export function gpuToQuery(s: GpuState): Record<string, string | null> {
  const custom = s.model === CUSTOM_MODEL;
  return {
    model: s.model,
    q: custom ? null : s.variant,
    ctx: s.context === DEFAULT_GPU.context ? null : String(s.context),
    conc: s.concurrency === DEFAULT_GPU.concurrency ? null : String(s.concurrency),
    view: s.view === DEFAULT_GPU.view ? null : s.view,
    sort: s.sort === DEFAULT_GPU.sort ? null : s.sort,
    region: s.region === DEFAULT_GPU.region ? null : s.region,
    params: custom && s.paramsB != null ? String(s.paramsB) : null,
    bits: custom && s.bits != null ? String(s.bits) : null,
  };
}

export interface ResolvedModel {
  entry: ModelEntry | null;
  variant: ModelVariant | null;
  /** the size is typed by hand: the address says so, or there is no catalog model to choose */
  custom: boolean;
  /** what the estimate is made from; null while there is nothing to estimate */
  input: FitInput | null;
}

/**
 * The model and the version the screen shows. A model the catalog does not have gives its first
 * model, a version the model does not have gives its first version.
 */
/** The change of the address that chooses a version of a model: the first version is what the address means without `q`. */
export function variantQuery(entry: { variants: ReadonlyArray<{ id: string }> }, id: string): { q: string | null } {
  return { q: id === entry.variants[0]?.id ? null : id };
}

export function resolveModel(s: GpuState, models: ModelCatalog | null): ResolvedModel {
  const list = models?.models ?? [];
  if (s.model === CUSTOM_MODEL || list.length === 0) {
    const typed = s.model === CUSTOM_MODEL && s.paramsB != null && s.bits != null;
    const input = typed ? { bytes: customBytes(s.paramsB as number, s.bits as number), arch: null, context: s.context, concurrency: s.concurrency } : null;
    return { entry: null, variant: null, custom: true, input };
  }
  const entry = list.find((m) => m.id === s.model) ?? list[0] ?? null;
  const variant = entry?.variants.find((v) => v.id === s.variant) ?? entry?.variants[0] ?? null;
  const input = entry && variant ? { bytes: variant.bytes, arch: entry.arch, context: s.context, concurrency: s.concurrency } : null;
  return { entry, variant, custom: false, input };
}
