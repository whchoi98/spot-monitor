/** The values of a model's structure that the KV cache estimate needs. */
export interface ModelArch {
  layers: number;
  kvHeads: number;
  headDim: number;
  /** the longest context the model's own configuration names; null when it names none */
  maxContext: number | null;
}

/** One downloadable version of a model: the original weights, a quantized repository or one GGUF quantization. */
export interface ModelVariant {
  /** 'orig' for the base repository, the id of the list file for a quantized repository, 'gguf-<name in lower case>' for GGUF */
  id: string;
  label: string;
  format: 'safetensors' | 'gguf';
  repo: string;
  /** the sum of the weight files */
  bytes: number;
  bitsPerParam: number | null;
}

export interface ModelEntry {
  /** the base repository on Hugging Face */
  id: string;
  name: string;
  params: number | null;
  /** null when the structure could not be read (a gated repository, or a configuration without the values) */
  arch: ModelArch | null;
  gated: boolean;
  /** epoch seconds of the collection these values come from */
  fetchedAt: number;
  variants: ModelVariant[];
}

export type ModelSkipReason = 'not-found' | 'no-weights' | 'error';

/** What the models job writes: every model it could read and the repositories it left out. */
export interface ModelCatalog {
  builtAt: number;
  models: ModelEntry[];
  skipped: Array<{ repo: string; reason: ModelSkipReason }>;
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0;
const isNumberOrNull = (value: unknown): boolean => value === null || (typeof value === 'number' && Number.isFinite(value));

const isArch = (value: unknown): boolean => isObject(value) && isCount(value['layers']) && isCount(value['kvHeads']) && isCount(value['headDim']) && isNumberOrNull(value['maxContext']);

const isVariant = (value: unknown): boolean =>
  isObject(value) &&
  typeof value['id'] === 'string' &&
  typeof value['label'] === 'string' &&
  (value['format'] === 'safetensors' || value['format'] === 'gguf') &&
  typeof value['repo'] === 'string' &&
  isCount(value['bytes']) &&
  isNumberOrNull(value['bitsPerParam']);

const isEntry = (value: unknown): boolean =>
  isObject(value) &&
  typeof value['id'] === 'string' &&
  typeof value['name'] === 'string' &&
  isNumberOrNull(value['params']) &&
  (value['arch'] === null || isArch(value['arch'])) &&
  typeof value['gated'] === 'boolean' &&
  typeof value['fetchedAt'] === 'number' &&
  Array.isArray(value['variants']) &&
  value['variants'].length > 0 &&
  value['variants'].every(isVariant);

/**
 * Whether an answer is a model catalog a screen can show and judge from. The catalog is a stored
 * file handed on as it is, and a page may be older or newer than the job that wrote it: what does
 * not have this shape is treated as an answer that did not load, not read into a blank screen.
 */
export function isModelCatalog(value: unknown): value is ModelCatalog {
  return (
    isObject(value) &&
    typeof value['builtAt'] === 'number' &&
    Number.isFinite(value['builtAt']) &&
    Array.isArray(value['models']) &&
    value['models'].every(isEntry) &&
    Array.isArray(value['skipped']) &&
    value['skipped'].every((item) => isObject(item) && typeof item['repo'] === 'string' && typeof item['reason'] === 'string')
  );
}
