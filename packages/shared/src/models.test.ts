import { describe, expect, it } from 'vitest';
import { isModelCatalog, type ModelCatalog } from './models.js';

const catalog = (): ModelCatalog => ({
  builtAt: 1_797_800_000,
  skipped: [{ repo: 'x/gone', reason: 'not-found' }],
  models: [
    {
      id: 'a/model', name: 'Model', params: 7.6e9, arch: { layers: 28, kvHeads: 4, headDim: 128, maxContext: 32768 }, gated: false, fetchedAt: 1_797_800_000,
      variants: [
        { id: 'orig', label: 'BF16', format: 'safetensors', repo: 'a/model', bytes: 15e9, bitsPerParam: 16 },
        { id: 'gguf-q4_k_m', label: 'Q4_K_M', format: 'gguf', repo: 'b/model-GGUF', bytes: 4.6e9, bitsPerParam: 4.9 },
      ],
    },
    { id: 'c/gated', name: 'Gated', params: null, arch: null, gated: true, fetchedAt: 1_797_700_000, variants: [{ id: 'orig', label: 'safetensors', format: 'safetensors', repo: 'c/gated', bytes: 1, bitsPerParam: null }] },
  ],
});
/** The catalog with one value replaced, by the path of the value. */
const withValue = (path: Array<string | number>, value: unknown): unknown => {
  const copy = JSON.parse(JSON.stringify(catalog())) as Record<string, unknown>;
  let at: Record<string | number, unknown> = copy;
  for (const key of path.slice(0, -1)) at = at[key] as Record<string | number, unknown>;
  const last = path[path.length - 1]!;
  if (value === undefined) delete at[last];
  else at[last] = value;
  return copy;
};

describe('isModelCatalog', () => {
  it('accepts what the models job writes, with or without models left out', () => {
    expect(isModelCatalog(catalog())).toBe(true);
    expect(isModelCatalog({ ...catalog(), skipped: [] })).toBe(true);
    expect(isModelCatalog(withValue(['models', 0, 'arch', 'maxContext'], null))).toBe(true);
  });

  it('refuses what is not an object with a build time, a model list and a list of what was left out', () => {
    for (const value of [null, undefined, 'catalog', 3, [], {}, { models: 3 }, { error: 'models-not-ready' }]) expect(isModelCatalog(value), JSON.stringify(value)).toBe(false);
    expect(isModelCatalog(withValue(['builtAt'], 'now'))).toBe(false);
    expect(isModelCatalog(withValue(['models'], {}))).toBe(false);
    expect(isModelCatalog(withValue(['skipped'], undefined))).toBe(false);
    expect(isModelCatalog(withValue(['skipped', 0], 'x/gone'))).toBe(false);
  });

  it('refuses a model the screen could not show or judge', () => {
    const broken: Array<[Array<string | number>, unknown]> = [
      [['models', 0], null],
      [['models', 0, 'id'], 7],
      [['models', 0, 'name'], undefined],
      [['models', 0, 'params'], '7B'],
      [['models', 0, 'gated'], 'manual'],
      [['models', 0, 'fetchedAt'], null],
      [['models', 0, 'arch'], { layers: 28 }],
      [['models', 0, 'arch', 'headDim'], 0],
      [['models', 0, 'variants'], undefined],
      [['models', 0, 'variants'], []],
      [['models', 0, 'variants', 1], null],
      [['models', 0, 'variants', 1, 'id'], 4],
      [['models', 0, 'variants', 1, 'label'], undefined],
      [['models', 0, 'variants', 1, 'format'], 'onnx'],
      [['models', 0, 'variants', 1, 'bytes'], 0],
      [['models', 0, 'variants', 1, 'bytes'], '4.6e9'],
      [['models', 0, 'variants', 1, 'bytes'], null],
    ];
    for (const [path, value] of broken) expect(isModelCatalog(withValue(path, value)), `${path.join('.')} = ${JSON.stringify(value)}`).toBe(false);
  });
});
