import { describe, expect, it } from 'vitest';
import { FIT, customBytes, fitGpu, fitsCpu, formatGiBytes, formulaLines, memoryNeed, servableTypes } from './fit.js';
import type { FitInput, Need } from './fit.js';
import type { ModelCatalog, ModelEntry } from './models.js';
import type { GpuSpec, InstanceCatalog, InstanceSpec } from './types.js';

const GiB = 2 ** 30;
const ARCH = { layers: 32, kvHeads: 8, headDim: 128 };
const INPUT: FitInput = { bytes: 10 * GiB, arch: ARCH, context: 8192, concurrency: 1 };
/** 12 GiB: a 10 GiB file, 1 GiB overhead, 1 GiB KV cache */
const NEED = memoryNeed(INPUT);
const gpu = (count: number, memMiBEach: number, memMiBTotal = count * memMiBEach): Pick<GpuSpec, 'count' | 'memMiBEach' | 'memMiBTotal'> => ({ count, memMiBEach, memMiBTotal });

describe('FIT', () => {
  it('holds the defaults and the bounds of the inputs', () => {
    expect(FIT).toEqual({ defaultContext: 8192, minContext: 256, maxContext: 1_048_576, defaultConcurrency: 1, maxConcurrency: 64 });
  });
});

describe('memoryNeed', () => {
  it('adds a tenth of the file and the KV cache of the model structure', () => {
    expect(NEED).toEqual({ fileBytes: 10737418240, overheadBytes: 1073741824, kvBytes: 1073741824, kvKind: 'arch', totalBytes: 12884901888 });
  });
  it('multiplies the KV cache by the concurrent requests', () => {
    const need = memoryNeed({ ...INPUT, concurrency: 4 });
    expect(need.kvBytes).toBe(4 * GiB);
    expect(need.totalBytes).toBe(15 * GiB);
  });
  it('adds a fifth of the file when the model structure was not read', () => {
    const need = memoryNeed({ ...INPUT, arch: null });
    expect(need.kvKind).toBe('share');
    expect(need.kvBytes).toBe(2 * GiB);
    expect(need.totalBytes).toBe(13 * GiB);
  });
  it('rounds the shares of a file up to whole bytes', () => {
    const need = memoryNeed({ bytes: 11, arch: null, context: 8192, concurrency: 1 });
    expect(need).toEqual({ fileBytes: 11, overheadBytes: 2, kvBytes: 3, kvKind: 'share', totalBytes: 16 });
  });
});

describe('fitGpu', () => {
  it('fits when the need is within 90% of the GPU memory', () => {
    expect(fitGpu(NEED, gpu(1, 15360))).toEqual({ verdict: 'ok', headroom: 0.2, gpus: 1 });
  });
  it('is tight when the file fits and the need does not stay within 90%', () => {
    expect(fitGpu(NEED, gpu(1, 12288))).toEqual({ verdict: 'tight', headroom: 0, gpus: 1 });
  });
  it('does not fit when the file is larger than the GPU memory', () => {
    expect(fitGpu(NEED, gpu(1, 8192))).toEqual({ verdict: 'no', headroom: -0.5, gpus: null });
  });
  it('names the smallest number of GPUs that holds the need within 90%', () => {
    expect(fitGpu(NEED, gpu(4, 8192))).toEqual({ verdict: 'ok', headroom: 0.625, gpus: 2 });
    expect(fitGpu(NEED, gpu(8, 24576))?.gpus).toBe(1);
    expect(fitGpu(NEED, gpu(8, 24576))?.verdict).toBe('ok');
  });
  it('names the smallest number of GPUs that holds the file when it is tight', () => {
    // 12 GiB needed, 12 GiB in all over three GPUs of 4 GiB: the 10 GiB file needs all three
    expect(fitGpu(NEED, gpu(3, 4096))).toEqual({ verdict: 'tight', headroom: 0, gpus: 3 });
  });
  it('fits at exactly 90%', () => {
    const exact: Need = { fileBytes: 7 * GiB, overheadBytes: GiB, kvBytes: GiB, kvKind: 'arch', totalBytes: 9 * GiB };
    expect(fitGpu(exact, gpu(1, 10240))?.verdict).toBe('ok');
    expect(fitGpu({ ...exact, totalBytes: 9 * GiB + 1 }, gpu(1, 10240))?.verdict).toBe('tight');
  });
  it('has no verdict without a GPU count or a total', () => {
    expect(fitGpu(NEED, gpu(1, 16384, 0))).toBeNull();
    expect(fitGpu(NEED, gpu(0, 16384, 16384))).toBeNull();
    expect(fitGpu(NEED, gpu(1, 16384, -1))).toBeNull();
    expect(fitGpu(NEED, gpu(1, 16384, Number.NaN))).toBeNull();
    expect(fitGpu(NEED, gpu(1.5, 16384, 16384))).toBeNull();
  });
  it('judges by the total and names no GPU count when count x memory is not the total', () => {
    expect(fitGpu(NEED, gpu(4, 8192, 24576))).toEqual({ verdict: 'ok', headroom: 0.5, gpus: null });
  });
  it('has no verdict for a need that is not a size', () => {
    expect(fitGpu({ ...NEED, totalBytes: Number.NaN }, gpu(1, 16384))).toBeNull();
    expect(fitGpu({ ...NEED, totalBytes: 0 }, gpu(1, 16384))).toBeNull();
  });
});

describe('fitsCpu', () => {
  it('needs the memory of the instance to hold the whole need', () => {
    expect(fitsCpu(NEED, 12288)).toBe(true);
    expect(fitsCpu(NEED, 12287)).toBe(false);
  });
});

describe('customBytes', () => {
  it('turns billions of parameters and bits per parameter into bytes', () => {
    expect(customBytes(7.6, 4)).toBe(3800000000);
    expect(customBytes(1, 16)).toBe(2000000000);
  });
});

describe('formatGiBytes', () => {
  it('writes two decimals', () => {
    expect(formatGiBytes(12884901888)).toBe('12.00 GiB');
    expect(formatGiBytes(4683074240)).toBe('4.36 GiB');
  });
});

describe('formulaLines', () => {
  it('writes the four lines of the estimate', () => {
    expect(formulaLines(NEED, INPUT)).toEqual([
      'file      = 10.00 GiB',
      'overhead  = file x 0.1 = 1.00 GiB',
      'kv_cache  = 2 x 32 layers x 8 kv_heads x 128 head_dim x 8192 tokens x 2 bytes x 1 requests = 1.00 GiB',
      'required  = file + overhead + kv_cache = 12.00 GiB',
    ]);
  });
  it('says so when the model structure was not read', () => {
    const input = { ...INPUT, arch: null };
    expect(formulaLines(memoryNeed(input), input)[2]).toBe('kv_cache  = file x 0.2 (model structure not read) = 2.00 GiB');
  });
});

describe('servableTypes', () => {
  const spec = (type: string, g: GpuSpec | null): InstanceSpec => {
    const [family = '', size = ''] = type.split('.');
    return { type, family, size, vcpu: 4, memMiB: 65536, arch: ['x86_64'], gpu: g };
  };
  const a10g: GpuSpec = { name: 'A10G', maker: 'NVIDIA', count: 1, memMiBEach: 23028, memMiBTotal: 23028 };
  const t4: GpuSpec = { name: 'T4', maker: 'NVIDIA', count: 1, memMiBEach: 15360, memMiBTotal: 15360 };
  const catalog: InstanceCatalog = {
    builtAt: 0,
    specs: {
      'g5.xlarge': spec('g5.xlarge', a10g),
      'g4dn.xlarge': spec('g4dn.xlarge', t4),
      'p9.xlarge': spec('p9.xlarge', null),
      'g9.xlarge': spec('g9.xlarge', { ...a10g, memMiBTotal: 0 }),
      'r7i.8xlarge': spec('r7i.8xlarge', null),
    },
    regions: {},
  };
  const model = (bytes: number): ModelEntry => ({
    id: 'a/b', name: 'B', params: null, arch: { ...ARCH, maxContext: null }, gated: false, fetchedAt: 0,
    variants: [
      { id: 'orig', label: 'BF16', format: 'safetensors', repo: 'a/b', bytes: bytes * 4, bitsPerParam: 16 },
      { id: 'gguf-q4_k_m', label: 'Q4_K_M', format: 'gguf', repo: 'a/b-GGUF', bytes, bitsPerParam: 4 },
    ],
  });
  const models = (...list: ModelEntry[]): ModelCatalog => ({ builtAt: 0, models: list, skipped: [] });

  it('is empty without a model', () => {
    expect(servableTypes(catalog, models())).toEqual(new Set());
  });
  it('holds the GPU types that fit one version of one model at the default context', () => {
    // the Q4 version needs 16 x 1.1 + 1 = 18.6 GiB: within 90% of 22.5 GiB, not of 15 GiB
    expect(servableTypes(catalog, models(model(16 * GiB)))).toEqual(new Set(['g5.xlarge']));
    expect(servableTypes(catalog, models(model(16 * GiB), model(8 * GiB)))).toEqual(new Set(['g5.xlarge', 'g4dn.xlarge']));
  });
  it('leaves out GPU types without a memory value and general types', () => {
    const all = servableTypes(catalog, models(model(GiB)));
    expect(all.has('p9.xlarge')).toBe(false);
    expect(all.has('g9.xlarge')).toBe(false);
    expect(all.has('r7i.8xlarge')).toBe(false);
  });
  it('ignores a version whose size is not a positive number', () => {
    const broken = model(GiB);
    broken.variants = [{ id: 'orig', label: 'BF16', format: 'safetensors', repo: 'a/b', bytes: Number.NaN, bitsPerParam: null }];
    expect(servableTypes(catalog, models(broken))).toEqual(new Set());
  });
});
