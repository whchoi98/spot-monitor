import { describe, expect, it } from 'vitest';
import { customBytes, type ModelCatalog, type ModelVariant } from '@spot-monitor/shared';
import { DEFAULT_FILTERS } from '../status/filters.js';
import { CUSTOM_MODEL, DEFAULT_GPU, MODELS_PATH, gpuToQuery, parseGpu, resolveModel, typedGpuNumber, type GpuState } from './gpuState.js';

const parse = (text: string): GpuState => parseGpu(new URLSearchParams(text));
const written = (s: GpuState): Record<string, string> =>
  Object.fromEntries(Object.entries(gpuToQuery(s)).filter((e): e is [string, string] => e[1] != null));

describe('the address of the GPU screen', () => {
  it('reads an empty address as the defaults', () => {
    expect(parse('')).toEqual(DEFAULT_GPU);
    expect(DEFAULT_GPU).toEqual({
      model: null, variant: null, context: 8192, concurrency: 1, view: 'table', sort: 'fit', region: DEFAULT_FILTERS.region, paramsB: null, bits: null,
    });
  });
  it('writes no default to the address', () => {
    expect(written(DEFAULT_GPU)).toEqual({});
    expect(Object.keys(gpuToQuery(DEFAULT_GPU)).sort()).toEqual(['bits', 'conc', 'ctx', 'model', 'params', 'q', 'region', 'sort', 'view']);
  });
  it('reads every value and writes it back', () => {
    const state = parse('model=Qwen/Qwen2.5-7B-Instruct&q=gguf-q4_k_m&ctx=32768&conc=4&view=matrix&sort=price&region=all');
    expect(state).toEqual({
      model: 'Qwen/Qwen2.5-7B-Instruct', variant: 'gguf-q4_k_m', context: 32768, concurrency: 4, view: 'matrix', sort: 'price', region: 'all', paramsB: null, bits: null,
    });
    expect(written(state)).toEqual({ model: 'Qwen/Qwen2.5-7B-Instruct', q: 'gguf-q4_k_m', ctx: '32768', conc: '4', view: 'matrix', sort: 'price', region: 'all' });
  });
  it('reads a model typed by hand', () => {
    const state = parse('model=custom&params=7.6&bits=4.5&q=orig');
    expect(state).toEqual({ ...DEFAULT_GPU, model: CUSTOM_MODEL, paramsB: 7.6, bits: 4.5 });
    expect(written(state)).toEqual({ model: 'custom', params: '7.6', bits: '4.5' });
  });
  it('reads the size of a model typed by hand only for that model', () => {
    expect(parse('model=a/b&params=7&bits=4')).toEqual({ ...DEFAULT_GPU, model: 'a/b' });
    expect(parse('params=7&bits=4')).toEqual(DEFAULT_GPU);
  });
  it.each([
    'model=%3Cscript%3E', 'model=a/b/c', 'model=/b', 'model=a/', 'model=Custom', 'q=Q4%20K', 'q=ORIG',
    'ctx=0', 'ctx=1e9', 'ctx=255', 'ctx=1048577', 'ctx=8192.5', 'ctx=-8192', 'ctx=',
    'conc=0', 'conc=65', 'conc=-1', 'conc=1.5', 'view=zz', 'sort=zz', 'sort=', 'region=zz', 'region=',
  ])('reads %s as the default', (text) => {
    expect(parse(text)).toEqual(DEFAULT_GPU);
  });
  it.each(['params=-1&bits=0', 'params=0&bits=65', 'params=2001&bits=0.5', 'params=abc&bits=x', 'params=1e3&bits=1e1', 'params=0.001&bits=64.5'])(
    'reads %s as no size',
    (text) => {
      expect(parse(`model=custom&${text}`)).toEqual({ ...DEFAULT_GPU, model: CUSTOM_MODEL });
    },
  );
  it('takes the ends of every range', () => {
    expect(parse('ctx=256&conc=64')).toMatchObject({ context: 256, concurrency: 64 });
    expect(parse('ctx=1048576')).toMatchObject({ context: 1_048_576 });
    expect(parse('model=custom&params=0.01&bits=1')).toMatchObject({ paramsB: 0.01, bits: 1 });
    expect(parse('model=custom&params=2000&bits=64')).toMatchObject({ paramsB: 2000, bits: 64 });
  });
  it('names the API path of the model catalog', () => {
    expect(MODELS_PATH).toBe('/api/catalog/models');
  });
});

describe('typedGpuNumber', () => {
  it.each([
    ['ctx', '32768', '32768'], ['ctx', ' 4096 ', '4096'], ['ctx', '256', '256'], ['ctx', '12', ''], ['ctx', '2000000', ''], ['ctx', '8k', ''], ['ctx', '', ''],
    ['conc', '8', '8'], ['conc', '64', '64'], ['conc', '0', ''], ['conc', '65', ''], ['conc', '1.5', ''],
    ['params', '7.6', '7.6'], ['params', '07.60', '7.6'], ['params', '2000', '2000'], ['params', '0', ''], ['params', '2001', ''], ['params', '-1', ''], ['params', '7,6', ''],
    ['bits', '4.5', '4.5'], ['bits', '16', '16'], ['bits', '0.5', ''], ['bits', '65', ''],
  ] as const)('reads %s typed as "%s" as "%s"', (name, text, value) => {
    expect(typedGpuNumber(name, text)).toBe(value);
  });
  it('agrees with what the address reads', () => {
    for (const [name, text] of [['ctx', '4096'], ['conc', '8'], ['params', '7.6'], ['bits', '4.5']] as const) {
      const state = parseGpu(new URLSearchParams({ model: 'custom', [name]: typedGpuNumber(name, text) }));
      expect(gpuToQuery(state)[name]).toBe(text);
    }
  });
});

const variant = (id: string, bytes: number, format: ModelVariant['format'] = 'safetensors'): ModelVariant => ({ id, label: id.toUpperCase(), format, repo: `r/${id}`, bytes, bitsPerParam: null });
const ARCH = { layers: 32, kvHeads: 8, headDim: 128, maxContext: 32768 };
const models: ModelCatalog = {
  builtAt: 1,
  skipped: [],
  models: [
    { id: 'a/first', name: 'First', params: 7e9, arch: ARCH, gated: false, fetchedAt: 1, variants: [variant('orig', 14e9), variant('gguf-q4_k_m', 4e9, 'gguf')] },
    { id: 'b/second', name: 'Second', params: null, arch: null, gated: true, fetchedAt: 1, variants: [variant('orig', 18e9), variant('awq', 6e9)] },
  ],
};
const state = (over: Partial<GpuState> = {}): GpuState => ({ ...DEFAULT_GPU, ...over });

describe('resolveModel', () => {
  it('gives the model and the version the address names', () => {
    const r = resolveModel(state({ model: 'b/second', variant: 'awq', context: 4096, concurrency: 2 }), models);
    expect(r.entry?.id).toBe('b/second');
    expect(r.variant?.id).toBe('awq');
    expect(r.custom).toBe(false);
    expect(r.input).toEqual({ bytes: 6e9, arch: null, context: 4096, concurrency: 2 });
  });
  it('takes the first model and its first version when the address names none', () => {
    const r = resolveModel(state(), models);
    expect(r.entry?.id).toBe('a/first');
    expect(r.variant?.id).toBe('orig');
    expect(r.input).toEqual({ bytes: 14e9, arch: ARCH, context: 8192, concurrency: 1 });
  });
  it('takes the first model for a model the catalog does not have', () => {
    const r = resolveModel(state({ model: 'x/none', variant: 'gguf-q4_k_m' }), models);
    expect(r.entry?.id).toBe('a/first');
    expect(r.variant?.id).toBe('gguf-q4_k_m');
  });
  it('takes the first version for a version of another model', () => {
    const r = resolveModel(state({ model: 'b/second', variant: 'gguf-q4_k_m' }), models);
    expect(r.variant?.id).toBe('orig');
    expect(r.input?.bytes).toBe(18e9);
  });
  it('sizes a model typed by hand from its parameters and bits', () => {
    const r = resolveModel(state({ model: CUSTOM_MODEL, paramsB: 7.6, bits: 4, context: 16384 }), models);
    expect(r).toEqual({ entry: null, variant: null, custom: true, input: { bytes: customBytes(7.6, 4), arch: null, context: 16384, concurrency: 1 } });
    expect(r.input?.bytes).toBe(3_800_000_000);
  });
  it('has nothing to estimate until both values of a model typed by hand are there', () => {
    expect(resolveModel(state({ model: CUSTOM_MODEL, paramsB: 7.6 }), models).input).toBeNull();
    expect(resolveModel(state({ model: CUSTOM_MODEL, bits: 4 }), models).input).toBeNull();
    expect(resolveModel(state({ model: CUSTOM_MODEL }), models)).toEqual({ entry: null, variant: null, custom: true, input: null });
  });
  it('leaves only the model typed by hand when there is no model catalog', () => {
    expect(resolveModel(state({ model: 'a/first' }), null)).toEqual({ entry: null, variant: null, custom: true, input: null });
    expect(resolveModel(state(), { builtAt: 1, models: [], skipped: [] })).toEqual({ entry: null, variant: null, custom: true, input: null });
    expect(resolveModel(state({ model: CUSTOM_MODEL, paramsB: 1, bits: 16 }), null).input?.bytes).toBe(2_000_000_000);
  });
  it('has nothing to estimate for a model without a version', () => {
    const bare: ModelCatalog = { builtAt: 1, skipped: [], models: [{ id: 'c/bare', name: 'Bare', params: null, arch: null, gated: false, fetchedAt: 1, variants: [] }] };
    expect(resolveModel(state(), bare)).toMatchObject({ custom: false, variant: null, input: null });
  });
});
