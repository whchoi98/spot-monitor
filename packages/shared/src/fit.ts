import { isGpuType } from './instance.js';
import type { ModelArch, ModelCatalog } from './models.js';
import type { GpuSpec, InstanceCatalog } from './types.js';

/** The defaults and the bounds of the two inputs a person sets for the estimate. */
export const FIT = { defaultContext: 8192, minContext: 256, maxContext: 1_048_576, defaultConcurrency: 1, maxConcurrency: 64 } as const;

const MIB = 2 ** 20;
const GIB = 2 ** 30;

export interface FitInput {
  /** the size of the weight files */
  bytes: number;
  arch: Pick<ModelArch, 'layers' | 'kvHeads' | 'headDim'> | null;
  /** tokens */
  context: number;
  /** requests served at the same time */
  concurrency: number;
}

/** The memory an inference server is estimated to need for one model version. */
export interface Need {
  fileBytes: number;
  overheadBytes: number;
  kvBytes: number;
  /** 'arch': from the model structure; 'share': a fifth of the file, because the structure was not read */
  kvKind: 'arch' | 'share';
  totalBytes: number;
}

/**
 * file x 1.1 + KV cache. The KV cache is 2 (keys and values) x layers x KV heads x head dimension
 * x context x 2 bytes (16-bit values) x concurrent requests; without the structure it is a fifth
 * of the file. Shares of the file are rounded up to whole bytes.
 */
export function memoryNeed(input: FitInput): Need {
  const fileBytes = input.bytes;
  const overheadBytes = Math.ceil(fileBytes / 10);
  const arch = input.arch;
  const kvBytes = arch ? 2 * arch.layers * arch.kvHeads * arch.headDim * input.context * 2 * input.concurrency : Math.ceil(fileBytes / 5);
  return { fileBytes, overheadBytes, kvBytes, kvKind: arch ? 'arch' : 'share', totalBytes: fileBytes + overheadBytes + kvBytes };
}

export interface Fit {
  /** 'ok': the need stays within 90% of the GPU memory; 'tight': the file fits, the need does not; 'no': the file does not fit */
  verdict: 'ok' | 'tight' | 'no';
  /** the share of the GPU memory left over; negative when the need is larger */
  headroom: number;
  /** the smallest number of GPUs that holds the need ('ok') or the file ('tight'); null for 'no' and when count x memory is not the total */
  gpus: number | null;
}

const positive = (v: number): boolean => Number.isFinite(v) && v > 0;
/** 90% as a comparison of whole numbers, so that a need of exactly 90% fits */
const within90 = (needBytes: number, haveBytes: number): boolean => needBytes * 10 <= haveBytes * 9;

/** The verdict for one instance type. Null when the type's GPU values or the need are not usable numbers: no verdict is better than a wrong one. */
export function fitGpu(need: Need, gpu: Pick<GpuSpec, 'count' | 'memMiBEach' | 'memMiBTotal'>): Fit | null {
  if (!positive(gpu.memMiBTotal) || !positive(gpu.count) || !Number.isInteger(gpu.count)) return null;
  if (!positive(need.totalBytes) || !positive(need.fileBytes)) return null;
  const total = gpu.memMiBTotal * MIB;
  const verdict = within90(need.totalBytes, total) ? 'ok' : need.fileBytes <= total ? 'tight' : 'no';
  const headroom = (total - need.totalBytes) / total;
  const consistent = positive(gpu.memMiBEach) && gpu.count * gpu.memMiBEach === gpu.memMiBTotal;
  if (verdict === 'no' || !consistent) return { verdict, headroom, gpus: null };
  const each = gpu.memMiBEach * MIB;
  const holds = (n: number): boolean => (verdict === 'ok' ? within90(need.totalBytes, n * each) : need.fileBytes <= n * each);
  let gpus = 1;
  while (gpus < gpu.count && !holds(gpus)) gpus += 1;
  return { verdict, headroom, gpus };
}

/** Whether an instance without a GPU has the memory for the whole need (GGUF versions can run on CPU). */
export function fitsCpu(need: Need, memMiB: number): boolean {
  return positive(need.totalBytes) && need.totalBytes <= memMiB * MIB;
}

/** The file size of a model given by hand: billions of parameters and bits per parameter. */
export function customBytes(paramsBillion: number, bits: number): number {
  return Math.round((paramsBillion * 1e9 * bits) / 8);
}

export function formatGiBytes(bytes: number): string {
  return `${(bytes / GIB).toFixed(2)} GiB`;
}

/** The estimate written out line by line, for the formula box. English only: it is shown as code. */
export function formulaLines(need: Need, input: FitInput): string[] {
  const arch = input.arch;
  const kv = arch
    ? `2 x ${arch.layers} layers x ${arch.kvHeads} kv_heads x ${arch.headDim} head_dim x ${input.context} tokens x 2 bytes x ${input.concurrency} requests`
    : 'file x 0.2 (model structure not read)';
  return [
    `file      = ${formatGiBytes(need.fileBytes)}`,
    `overhead  = file x 0.1 = ${formatGiBytes(need.overheadBytes)}`,
    `kv_cache  = ${kv} = ${formatGiBytes(need.kvBytes)}`,
    `required  = file + overhead + kv_cache = ${formatGiBytes(need.totalBytes)}`,
  ];
}

/**
 * The GPU types that fit at least one version of one catalog model at the default context with
 * one request. Placement scores are collected for these first.
 */
export function servableTypes(catalog: InstanceCatalog, models: ModelCatalog): Set<string> {
  let smallest: Need | null = null;
  for (const model of models.models) {
    for (const variant of model.variants) {
      if (!positive(variant.bytes)) continue;
      const need = memoryNeed({ bytes: variant.bytes, arch: model.arch, context: FIT.defaultContext, concurrency: FIT.defaultConcurrency });
      // 'ok' depends on the total alone, so the smallest need decides for every type
      if (positive(need.totalBytes) && (smallest === null || need.totalBytes < smallest.totalBytes)) smallest = need;
    }
  }
  const out = new Set<string>();
  if (smallest === null) return out;
  for (const spec of Object.values(catalog.specs)) {
    if (!spec.gpu || !isGpuType(spec)) continue;
    if (fitGpu(smallest, spec.gpu)?.verdict === 'ok') out.add(spec.type);
  }
  return out;
}
