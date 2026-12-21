import type { ModelCatalog, ModelEntry } from '@spot-monitor/shared';
import { MODEL_CATALOG_KEY, readJsonGz, writeJsonGz } from '@spot-monitor/store';
import { describe, expect, it } from 'vitest';
import { HfError, parseHfModel } from '../hf.js';
import type { HfApi, HfModelInfo } from '../hf.js';
import { parseModelConfig } from '../modelConfig.js';
import { fakeDeps, fixture } from '../testing/fakes.js';
import { runModels } from './models.js';

const NOW = 1_797_800_000;
const DAY = 86400;
const QWEN = 'Qwen/Qwen2.5-7B-Instruct';
const QWEN_AWQ = 'Qwen/Qwen2.5-7B-Instruct-AWQ';
const QWEN_GGUF = 'bartowski/Qwen2.5-7B-Instruct-GGUF';
const GEMMA = 'google/gemma-2-9b-it';

const CONFIG = parseModelConfig({
  ggufQuants: ['Q4_K_M', 'Q8_0'],
  models: [
    { repo: QWEN, name: 'Qwen2.5 7B Instruct', quantized: [{ id: 'awq', label: 'AWQ 4bit', repo: QWEN_AWQ }], gguf: { repo: QWEN_GGUF } },
    { repo: GEMMA, name: 'Gemma 2 9B IT' },
  ],
});

const awq: HfModelInfo = {
  id: QWEN_AWQ, gated: false, params: 1_500_000_000, dtypes: { I32: 1_000_000_000, F16: 500_000_000 },
  files: [{ name: 'model-00001-of-00002.safetensors', size: 3_000_000_000 }, { name: 'model-00002-of-00002.safetensors', size: 2_500_000_000 }],
};
const answers = (): Record<string, HfModelInfo | Error> => ({
  [QWEN]: parseHfModel(fixture('hf/Qwen__Qwen2.5-7B-Instruct.model.json')),
  [QWEN_AWQ]: awq,
  [QWEN_GGUF]: parseHfModel(fixture('hf/bartowski__Qwen2.5-7B-Instruct-GGUF.model.json')),
  [GEMMA]: parseHfModel(fixture('hf/google__gemma-2-9b-it.model.json')),
});
const configs = (): Record<string, unknown> => ({ [QWEN]: fixture('hf/Qwen__Qwen2.5-7B-Instruct.config.json') });

/** A repository without an answer is refused with 401, as Hugging Face does for one that does not exist. */
function fakeHf(models: Record<string, HfModelInfo | Error>, configFiles: Record<string, unknown> = configs()): HfApi & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    async model(repo) {
      calls.push(`model ${repo}`);
      const answer = models[repo];
      if (answer === undefined) throw new HfError(401);
      if (answer instanceof Error) throw answer;
      return answer;
    },
    async config(repo) {
      calls.push(`config ${repo}`);
      const answer = configFiles[repo];
      if (answer instanceof Error) throw answer;
      return answer ?? null;
    },
  };
}

const setup = (models = answers(), configFiles = configs()) => {
  const hf = fakeHf(models, configFiles);
  return { deps: fakeDeps({ now: NOW, hf }), hf };
};
const run = (deps: ReturnType<typeof fakeDeps>) => runModels(deps, { config: CONFIG, spacingMs: 0 });
const read = async (deps: ReturnType<typeof fakeDeps>) => {
  const catalog = await readJsonGz<ModelCatalog>(deps.objects, MODEL_CATALOG_KEY);
  if (!catalog) throw new Error('no model catalog');
  return catalog;
};
const previous = (fetchedAt: number): ModelEntry => ({
  id: QWEN, name: 'Old name', params: 7, arch: { layers: 1, kvHeads: 1, headDim: 1, maxContext: null }, gated: false, fetchedAt,
  variants: [{ id: 'orig', label: 'BF16', format: 'safetensors', repo: QWEN, bytes: 14, bitsPerParam: 16 }],
});
const seed = (deps: ReturnType<typeof fakeDeps>, entry: ModelEntry) =>
  writeJsonGz(deps.objects, MODEL_CATALOG_KEY, { builtAt: entry.fetchedAt, models: [entry], skipped: [] } satisfies ModelCatalog);

describe('runModels', () => {
  it('writes the versions of a model in the order original, quantized repositories, GGUF', async () => {
    const { deps } = setup();
    expect(await run(deps)).toEqual({ count: 2 });
    const catalog = await read(deps);
    expect(catalog.builtAt).toBe(NOW);
    expect(catalog.skipped).toEqual([]);
    expect(catalog.models[0]).toEqual({
      id: QWEN, name: 'Qwen2.5 7B Instruct', params: 7615616512, arch: { layers: 28, kvHeads: 4, headDim: 128, maxContext: 32768 }, gated: false, fetchedAt: NOW,
      variants: [
        { id: 'orig', label: 'BF16', format: 'safetensors', repo: QWEN, bytes: 15231271888, bitsPerParam: 16 },
        { id: 'awq', label: 'AWQ 4bit', format: 'safetensors', repo: QWEN_AWQ, bytes: 5_500_000_000, bitsPerParam: 5.8 },
        { id: 'gguf-q4_k_m', label: 'Q4_K_M', format: 'gguf', repo: QWEN_GGUF, bytes: 4683074240, bitsPerParam: 4.9 },
        { id: 'gguf-q8_0', label: 'Q8_0', format: 'gguf', repo: QWEN_GGUF, bytes: 8098525888, bitsPerParam: 8.5 },
      ],
    });
  });
  it('keeps a gated model without its structure', async () => {
    const { deps } = setup();
    await run(deps);
    expect((await read(deps)).models[1]).toEqual({
      id: GEMMA, name: 'Gemma 2 9B IT', params: 9241705984, arch: null, gated: true, fetchedAt: NOW,
      variants: [{ id: 'orig', label: 'BF16', format: 'safetensors', repo: GEMMA, bytes: 18483466448, bitsPerParam: 16 }],
    });
  });
  it('stores the build time in the metadata of the object', async () => {
    const { deps } = setup();
    await run(deps);
    expect(await deps.objects.get(MODEL_CATALOG_KEY)).toMatchObject({ status: 'ok', metadata: { 'built-at': String(NOW) } });
  });
  it('asks for the quantizations the model names in place of the default ones', async () => {
    const { deps } = setup();
    const config = parseModelConfig({ ggufQuants: ['Q4_K_M'], models: [{ repo: QWEN, name: 'Q', gguf: { repo: QWEN_GGUF, quants: ['Q6_K'] } }] });
    await runModels(deps, { config, spacingMs: 0 });
    expect((await read(deps)).models[0]?.variants.map((v) => v.id)).toEqual(['orig', 'gguf-q6_k']);
  });

  it('leaves out a base repository that is not there and has no earlier value', async () => {
    const models = answers();
    delete models[QWEN];
    const { deps, hf } = setup(models);
    expect(await run(deps)).toEqual({ count: 1 });
    const catalog = await read(deps);
    expect(catalog.models.map((m) => m.id)).toEqual([GEMMA]);
    expect(catalog.skipped).toEqual([{ repo: QWEN, reason: 'not-found' }]);
    // nothing else of that model is asked for
    expect(hf.calls).toEqual([`model ${QWEN}`, `model ${GEMMA}`, `config ${GEMMA}`]);
  });
  it('leaves out a model without a weight file', async () => {
    const models = answers();
    models[GEMMA] = { id: GEMMA, gated: false, params: null, dtypes: {}, files: [{ name: 'README.md', size: 5 }] };
    const { deps } = setup(models);
    await run(deps);
    expect((await read(deps)).skipped).toEqual([{ repo: GEMMA, reason: 'no-weights' }]);
  });
  it('keeps the earlier value of a model that failed when it is at most 7 days old', async () => {
    const models = answers();
    models[QWEN] = new HfError(500);
    const { deps } = setup(models);
    const old = previous(NOW - 6 * DAY);
    await seed(deps, old);
    // the count is of the models this run read: the kept one is not among them
    expect(await run(deps)).toEqual({ count: 1 });
    const catalog = await read(deps);
    expect(catalog.models[0]).toEqual(old);
    expect(catalog.skipped).toEqual([]);
    expect(deps.logs).toContainEqual({ job: 'models', repo: QWEN, ok: false, kept: true, err: 'HfError: status 500' });
  });
  it('leaves out a model that failed when its earlier value is older than 7 days', async () => {
    const models = answers();
    models[QWEN] = new HfError(500);
    const { deps } = setup(models);
    await seed(deps, previous(NOW - 8 * DAY));
    await run(deps);
    const catalog = await read(deps);
    expect(catalog.models.map((m) => m.id)).toEqual([GEMMA]);
    expect(catalog.skipped).toEqual([{ repo: QWEN, reason: 'error' }]);
  });
  it('drops only the version of a quantized repository that failed', async () => {
    const models = answers();
    delete models[QWEN_AWQ];
    const { deps } = setup(models);
    await run(deps);
    const catalog = await read(deps);
    expect(catalog.models[0]?.variants.map((v) => v.id)).toEqual(['orig', 'gguf-q4_k_m', 'gguf-q8_0']);
    expect(catalog.skipped).toEqual([{ repo: QWEN_AWQ, reason: 'not-found' }]);
  });
  it('leaves out a quantized repository whose file list lacks a shard and keeps the other versions', async () => {
    const models = answers();
    models[QWEN_AWQ] = { ...awq, files: [{ name: 'model-00001-of-00003.safetensors', size: 3_000_000_000 }, { name: 'model-00002-of-00003.safetensors', size: 2_500_000_000 }] };
    const { deps } = setup(models);
    expect(await run(deps)).toEqual({ count: 2 });
    const catalog = await read(deps);
    expect(catalog.skipped).toEqual([{ repo: QWEN_AWQ, reason: 'no-weights' }]);
    expect(catalog.models[0]?.variants.map((v) => v.id)).toEqual(['orig', 'gguf-q4_k_m', 'gguf-q8_0']);
  });
  it('lists a base repository whose file list lacks a shard as left out, once, and keeps the other versions', async () => {
    const models = answers();
    models[QWEN] = { ...(models[QWEN] as HfModelInfo), files: [{ name: 'model-00001-of-00004.safetensors', size: 3_000_000_000 }, { name: 'model-00002-of-00004.safetensors', size: 2_500_000_000 }] };
    const { deps } = setup(models);
    expect(await run(deps)).toEqual({ count: 2 });
    const catalog = await read(deps);
    expect(catalog.models[0]?.variants.map((v) => v.id)).toEqual(['awq', 'gguf-q4_k_m', 'gguf-q8_0']);
    expect(catalog.skipped).toEqual([{ repo: QWEN, reason: 'no-weights' }]);
  });
  it('drops the GGUF versions when the GGUF repository failed', async () => {
    const models = answers();
    models[QWEN_GGUF] = new HfError(429);
    const { deps } = setup(models);
    await run(deps);
    const catalog = await read(deps);
    expect(catalog.models[0]?.variants.map((v) => v.id)).toEqual(['orig', 'awq']);
    expect(catalog.skipped).toEqual([{ repo: QWEN_GGUF, reason: 'error' }]);
  });
  it('goes on with the next model after a refusal for the rate and after a timeout', async () => {
    const models = answers();
    models[QWEN] = new HfError(429);
    const timeout = new Error('The operation was aborted due to timeout');
    timeout.name = 'TimeoutError';
    models[GEMMA] = timeout;
    const config = parseModelConfig({
      ggufQuants: ['Q4_K_M'],
      models: [{ repo: QWEN, name: 'A' }, { repo: GEMMA, name: 'B' }, { repo: QWEN_AWQ, name: 'C' }],
    });
    const { deps } = setup(models);
    expect(await runModels(deps, { config, spacingMs: 0 })).toEqual({ count: 1 });
    const catalog = await read(deps);
    expect(catalog.models.map((m) => m.id)).toEqual([QWEN_AWQ]);
    expect(catalog.skipped).toEqual([{ repo: QWEN, reason: 'error' }, { repo: GEMMA, reason: 'error' }]);
  });
  it('fails without writing when no model could be read', async () => {
    const { deps } = setup({});
    await expect(run(deps)).rejects.toThrow('models: no model could be read');
    expect((await deps.objects.get(MODEL_CATALOG_KEY)).status).not.toBe('ok');
  });
  it('leaves an old catalog as it is when no model could be read', async () => {
    const { deps } = setup({});
    const old = previous(NOW - 8 * DAY);
    await seed(deps, old);
    await expect(run(deps)).rejects.toThrow('models: no model could be read');
    expect((await read(deps)).models).toEqual([old]);
  });
  it('fails without writing when it read nothing new, though every model has an earlier value', async () => {
    const { deps } = setup({ [QWEN]: new HfError(429), [GEMMA]: new HfError(429) });
    const old = previous(NOW - 6 * DAY);
    await seed(deps, old);
    await expect(run(deps)).rejects.toThrow('models: no model could be read (1 kept from before, 1 left out)');
    // the catalog keeps the time it was built: what tells its age still tells it
    const catalog = await read(deps);
    expect(catalog.builtAt).toBe(NOW - 6 * DAY);
    expect(catalog.models).toEqual([old]);
  });
  it('stops asking when its time is used up, writes what it read and fails', async () => {
    const config = parseModelConfig({
      ggufQuants: ['Q4_K_M'],
      models: [{ repo: QWEN, name: 'A' }, { repo: QWEN_AWQ, name: 'B' }, { repo: GEMMA, name: 'C' }, { repo: QWEN_GGUF, name: 'D' }],
    });
    const { deps, hf } = setup();
    await seed(deps, { ...previous(NOW - DAY), id: GEMMA });
    // every answer takes 200 seconds: the fourth request would start 600 seconds in
    let ms = 0;
    const slow: HfApi = {
      model: (repo) => hf.model(repo).finally(() => (ms += 200_000)),
      config: (repo) => hf.config(repo).finally(() => (ms += 200_000)),
    };
    const run4 = runModels({ ...deps, hf: slow }, { config, spacingMs: 0, clock: () => ms });
    await expect(run4).rejects.toThrow('models: stopped (the time of 480 s is used up): 2 read, 1 kept from before, 1 left out');
    expect(hf.calls).toEqual([`model ${QWEN}`, `config ${QWEN}`, `model ${QWEN_AWQ}`]);
    const catalog = await read(deps);
    expect(catalog.builtAt).toBe(NOW);
    expect(catalog.models.map((m) => [m.id, m.fetchedAt])).toEqual([[QWEN, NOW], [QWEN_AWQ, NOW], [GEMMA, NOW - DAY]]);
    expect(catalog.skipped).toEqual([{ repo: QWEN_GGUF, reason: 'error' }]);
    expect(deps.logs).toContainEqual({ job: 'models', stopped: 'the time of 480 s is used up' });
  });
  it('stops asking after five requests in a row without an answer', async () => {
    const timeout = () => Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });
    const repos = ['a/one', 'a/two', 'a/three', 'a/four', 'a/five', 'a/six', 'a/seven'];
    const config = parseModelConfig({ ggufQuants: ['Q4_K_M'], models: repos.map((repo) => ({ repo, name: repo })) });
    const { deps, hf } = setup(Object.fromEntries(repos.map((repo) => [repo, timeout()])));
    await expect(runModels(deps, { config, spacingMs: 0 })).rejects.toThrow('models: no model could be read (0 kept from before, 7 left out)');
    expect(hf.calls).toEqual(repos.slice(0, 5).map((repo) => `model ${repo}`));
    expect(deps.logs).toContainEqual({ job: 'models', stopped: '5 requests in a row got no answer' });
  });
  it('does not count a repository that is not there, or a refusal before an answer, toward the stop', async () => {
    const repos = ['a/one', 'a/two', 'a/three', 'a/four', 'a/five', 'a/six'];
    const config = parseModelConfig({ ggufQuants: ['Q4_K_M'], models: [...repos.map((repo) => ({ repo, name: repo })), { repo: QWEN_AWQ, name: 'Last' }] });
    // four refusals for the rate, an answer that the repository is not there, a server error, then a model
    const { deps, hf } = setup({ 'a/one': new HfError(429), 'a/two': new HfError(429), 'a/three': new HfError(429), 'a/four': new HfError(429), 'a/six': new HfError(503), [QWEN_AWQ]: awq });
    expect(await runModels(deps, { config, spacingMs: 0 })).toEqual({ count: 1 });
    expect(hf.calls.filter((call) => call.startsWith('model '))).toHaveLength(7);
    expect((await read(deps)).models.map((m) => m.id)).toEqual([QWEN_AWQ]);
  });
  it('reads a catalog that is not a catalog as no earlier value', async () => {
    const models = answers();
    models[QWEN] = new HfError(500);
    const { deps } = setup(models);
    await deps.objects.put(MODEL_CATALOG_KEY, Buffer.from('not gzip'), { contentType: 'application/json', contentEncoding: 'gzip' });
    expect(await run(deps)).toEqual({ count: 1 });
    await writeJsonGz(deps.objects, MODEL_CATALOG_KEY, { models: 'x' });
    expect(await run(deps)).toEqual({ count: 1 });
  });

  it('keeps the structure of the earlier value when the configuration file could not be asked for', async () => {
    const { deps } = setup(answers(), { [QWEN]: new HfError(503) });
    const old = previous(NOW - 2 * DAY);
    await seed(deps, old);
    await run(deps);
    const entry = (await read(deps)).models[0];
    expect(entry?.arch).toEqual(old.arch);
    expect(entry?.fetchedAt).toBe(NOW);
    expect(entry?.name).toBe('Qwen2.5 7B Instruct');
  });
  it('has no structure when the configuration file could not be asked for and there is no earlier value', async () => {
    const { deps } = setup(answers(), { [QWEN]: new HfError(503) });
    await run(deps);
    expect((await read(deps)).models[0]?.arch).toBeNull();
  });
  it('drops a GGUF file that is too small for the parameter count', async () => {
    const models = answers();
    // 1 GB for 7.6 billion parameters is about 1 bit per parameter: an auxiliary file, not the model
    models[QWEN_GGUF] = { id: QWEN_GGUF, gated: false, params: null, dtypes: {}, files: [{ name: 'x-Q4_K_M.gguf', size: 1_000_000_000 }, { name: 'x-Q8_0.gguf', size: 8_000_000_000 }] };
    const { deps } = setup(models);
    await run(deps);
    expect((await read(deps)).models[0]?.variants.map((v) => v.id)).toEqual(['orig', 'awq', 'gguf-q8_0']);
  });
  it('stores no text of a file name', async () => {
    const models = answers();
    models[QWEN_GGUF] = { id: '<script>', gated: false, params: null, dtypes: {}, files: [{ name: '<img src=x>-Q4_K_M.gguf', size: 4_000_000_000 }] };
    models[QWEN] = { ...(models[QWEN] as HfModelInfo), id: '<b>', dtypes: { '<i>': 7615616512 } };
    const { deps } = setup(models);
    await run(deps);
    const catalog = await read(deps);
    expect(JSON.stringify(catalog)).not.toMatch(/[<>]/);
    expect(catalog.models[0]?.variants.map((v) => v.label)).toEqual(['safetensors', 'AWQ 4bit', 'Q4_K_M']);
  });
  it('logs what it collected', async () => {
    const models = answers();
    delete models[QWEN_AWQ];
    const { deps } = setup(models);
    await run(deps);
    expect(deps.logs).toContainEqual({ job: 'models', models: 2, versions: 4, skipped: [{ repo: QWEN_AWQ, reason: 'not-found' }] });
  });
});
