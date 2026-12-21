import { describe, expect, it } from 'vitest';
import { HfError, dtypeLabel, ggufBytes, makeHfApi, parseArch, parseHfModel, safetensorsBytes } from './hf.js';
import { fixture } from './testing/fakes.js';

const qwen = () => parseHfModel(fixture('hf/Qwen__Qwen2.5-7B-Instruct.model.json'));
const gemma = () => parseHfModel(fixture('hf/google__gemma-2-9b-it.model.json'));
const gguf = () => parseHfModel(fixture('hf/bartowski__Qwen2.5-7B-Instruct-GGUF.model.json'));
const file = (name: string, size: number | null = 1) => ({ name, size });

describe('parseHfModel', () => {
  it('reads the parameter counts, the access restriction and the files', () => {
    const info = qwen();
    expect(info.id).toBe('Qwen/Qwen2.5-7B-Instruct');
    expect(info.params).toBe(7615616512);
    expect(info.dtypes).toEqual({ BF16: 7615616512 });
    expect(info.gated).toBe(false);
    expect(info.files).toContainEqual({ name: 'model-00001-of-00004.safetensors', size: 3945441440 });
  });
  it('reads a gated repository as gated', () => {
    expect(gemma().gated).toBe(true);
    expect(parseHfModel({ id: 'a/b', gated: 'auto' }).gated).toBe(true);
  });
  it('reads the parameter count of a GGUF repository', () => {
    expect(gguf().params).toBe(7615616512);
    expect(gguf().dtypes).toEqual({});
  });
  it('keeps a file without a size as a file whose size is not known', () => {
    const info = parseHfModel({ id: 'a/b', siblings: [{ rfilename: 'model.safetensors' }, { rfilename: 'x.gguf', size: -1 }, { rfilename: 'y.gguf', size: 1.5 }] });
    expect(info.files).toEqual([file('model.safetensors', null), file('x.gguf', null), file('y.gguf', null)]);
    expect(info.params).toBeNull();
    expect(info.gated).toBe(false);
  });
  it('refuses an answer that is not a model', () => {
    for (const raw of [null, 'x', [], {}, { id: 5 }]) expect(() => parseHfModel(raw)).toThrow('hf: unexpected model answer');
  });
  it('ignores parameter counts that are not counts', () => {
    const info = parseHfModel({ id: 'a/b', safetensors: { parameters: { BF16: 10, F32: -1, I8: 'x' }, total: 0 } });
    expect(info.dtypes).toEqual({ BF16: 10 });
    expect(info.params).toBeNull();
  });
});

describe('safetensorsBytes', () => {
  it('adds up the weight files', () => {
    expect(safetensorsBytes(qwen().files)).toBe(15231271888);
    expect(safetensorsBytes(gemma().files)).toBe(18483466448);
  });
  it('has no size without a weight file or without the size of one', () => {
    expect(safetensorsBytes([file('README.md', 5)])).toBeNull();
    expect(safetensorsBytes([file('a.safetensors', 5), file('b.safetensors', null)])).toBeNull();
    expect(safetensorsBytes([file('a.safetensors', 0)])).toBeNull();
  });
  it('counts the files at the top of the repository, and those in folders only when the top has none', () => {
    expect(safetensorsBytes([file('model.safetensors', 10), file('onnx/model.safetensors', 5)])).toBe(10);
    expect(safetensorsBytes([file('sub/a.safetensors', 3), file('sub/b.safetensors', 4)])).toBe(7);
  });
  it('has no size when the list lacks a shard of a split file', () => {
    const two = [file('model-00001-of-00003.safetensors', 5), file('model-00002-of-00003.safetensors', 7)];
    expect(safetensorsBytes(two)).toBeNull();
    expect(safetensorsBytes([file('model.safetensors', 4), ...two])).toBeNull();
    expect(safetensorsBytes([file('model-00001-of-00002.safetensors', 5), file('model-00001-of-00002.safetensors', 5)])).toBeNull();
  });
  it('counts a split file whose parts are numbered from zero, with the count or the last number as the total', () => {
    // openai/gpt-oss-20b on 2026-12-21: three parts numbered 0 to 2 "of 2", and a copy in a folder
    const lastAsTotal = [file('model-00000-of-00002.safetensors', 4_792_272_488), file('model-00001-of-00002.safetensors', 4_798_702_184), file('model-00002-of-00002.safetensors', 4_170_342_232)];
    expect(safetensorsBytes([...lastAsTotal, file('original/model.safetensors', 13_761_300_984)])).toBe(13_761_316_904);
    expect(safetensorsBytes([...lastAsTotal].reverse())).toBe(13_761_316_904);
    expect(safetensorsBytes([file('model-00000-of-00002.safetensors', 5), file('model-00001-of-00002.safetensors', 7)])).toBe(12);
  });

  it('has no size when the numbers of the parts do not run on, or go past the total', () => {
    expect(safetensorsBytes([file('model-00000-of-00002.safetensors', 5), file('model-00002-of-00002.safetensors', 7)])).toBeNull();
    expect(safetensorsBytes([1, 2, 3, 5].map((n) => file(`model-0000${n}-of-00004.safetensors`, 5)))).toBeNull();
    expect(safetensorsBytes([0, 1, 2, 3].map((n) => file(`model-0000${n}-of-00002.safetensors`, 5)))).toBeNull();
    expect(safetensorsBytes([2, 3].map((n) => file(`model-0000${n}-of-00002.safetensors`, 5)))).toBeNull();
  });

  it('adds a file that is not a shard to a complete split file', () => {
    const three = [file('model-00001-of-00003.safetensors', 5), file('model-00002-of-00003.safetensors', 7), file('model-00003-of-00003.safetensors', 3)];
    expect(safetensorsBytes([...three, file('model_extra_tensors.safetensors', 2)])).toBe(17);
    expect(safetensorsBytes([three[2]!, file('model_extra_tensors.safetensors', 2), three[0]!, three[1]!])).toBe(17);
  });
  it('counts a single file and a complete split file of the same name once: the larger of the two', () => {
    const halves = [file('model-00001-of-00002.safetensors', 5), file('model-00002-of-00002.safetensors', 5)];
    expect(safetensorsBytes([file('model.safetensors', 10), ...halves])).toBe(10);
    expect(safetensorsBytes([...halves, file('model.safetensors', 10)])).toBe(10);
    expect(safetensorsBytes([halves[1]!, file('model.safetensors', 8), halves[0]!])).toBe(10);
    expect(safetensorsBytes([file('model.safetensors', 12), ...halves, file('model_extra_tensors.safetensors', 2)])).toBe(14);
    // a single file of another name is another file
    expect(safetensorsBytes([file('adapter.safetensors', 3), ...halves])).toBe(13);
    expect(safetensorsBytes([file('model.safetensors', null), ...halves])).toBeNull();
  });
});

describe('ggufBytes', () => {
  it('finds the file of a quantization by the end of its name', () => {
    expect(ggufBytes(gguf().files, 'Q4_K_M')).toBe(4683074240);
    expect(ggufBytes(gguf().files, 'Q8_0')).toBe(8098525888);
  });
  it('does not count a longer name that starts the same', () => {
    expect(ggufBytes(gguf().files, 'Q6_K')).toBe(6254199488);
  });
  it('has no size for a quantization the repository does not hold', () => {
    expect(ggufBytes(gguf().files, 'Q9_Z')).toBeNull();
    expect(ggufBytes([], 'Q4_K_M')).toBeNull();
  });
  it('adds up the parts of a split file', () => {
    expect(ggufBytes([file('x-Q8_0-00001-of-00002.gguf', 5), file('x-Q8_0-00002-of-00002.gguf', 7)], 'Q8_0')).toBe(12);
    expect(ggufBytes([file('Q8_0/x-Q8_0-00001-of-00002.gguf', 5), file('Q8_0/x-Q8_0-00002-of-00002.gguf', 7)], 'Q8_0')).toBe(12);
  });
  it('has no size when a part is missing or a size is not known', () => {
    expect(ggufBytes([file('x-Q8_0-00001-of-00003.gguf', 5), file('x-Q8_0-00002-of-00003.gguf', 7)], 'Q8_0')).toBeNull();
    expect(ggufBytes([file('x-Q8_0-00001-of-00002.gguf', 5), file('x-Q8_0-00002-of-00002.gguf', null)], 'Q8_0')).toBeNull();
    expect(ggufBytes([file('x-Q4_K_M.gguf', null)], 'Q4_K_M')).toBeNull();
  });
  it('matches without regard to case', () => {
    expect(ggufBytes([file('qwen2.5-7b-instruct-q4_k_m.gguf', 9)], 'Q4_K_M')).toBe(9);
    expect(ggufBytes([file('model.Q4_K_M.GGUF', 9)], 'q4_k_m')).toBe(9);
  });
  it('takes the largest file of the name and leaves the auxiliary files out', () => {
    const files = [file('mmproj-x-Q8_0.gguf', 900), file('dflash-x-Q8_0.gguf', 3), file('x-Q8_0.gguf', 100), file('mtp-x-Q8_0.gguf', 4)];
    expect(ggufBytes(files, 'Q8_0')).toBe(100);
  });
  it('counts a quantization once when it is there as one file and as split parts, in any order', () => {
    const single = file('x-q4_k_m.gguf', 9_000_000_000);
    const parts = [file('x-q4_k_m-00001-of-00002.gguf', 5_000_000_000), file('x-q4_k_m-00002-of-00002.gguf', 4_000_000_000)];
    expect(ggufBytes([single, ...parts], 'Q4_K_M')).toBe(9_000_000_000);
    expect(ggufBytes([...parts, single], 'Q4_K_M')).toBe(9_000_000_000);
    expect(ggufBytes([parts[1]!, single, parts[0]!], 'Q4_K_M')).toBe(9_000_000_000);
  });
  it('takes the larger of the single file and the complete split parts, never their sum', () => {
    const files = [file('x-q8_0.gguf', 9), file('x-q8_0-00001-of-00002.gguf', 5), file('x-q8_0-00002-of-00002.gguf', 3)];
    expect(ggufBytes(files, 'Q8_0')).toBe(9);
    expect(ggufBytes([...files].reverse(), 'Q8_0')).toBe(9);
  });
  it('uses the single file when the split parts are not all there', () => {
    expect(ggufBytes([file('x-q4_k_m-00001-of-00002.gguf', 5), file('x-q4_k_m.gguf', 9)], 'Q4_K_M')).toBe(9);
    expect(ggufBytes([file('x-q4_k_m.gguf', 9), file('x-q4_k_m-00001-of-00002.gguf', 5)], 'Q4_K_M')).toBe(9);
    expect(ggufBytes([file('x-q4_k_m-00001-of-00002.gguf', 5)], 'Q4_K_M')).toBeNull();
  });
  it('counts the same split parts in two folders once', () => {
    const files = ['a', 'b'].flatMap((dir) => [file(`${dir}/x-Q8_0-00001-of-00002.gguf`, 5), file(`${dir}/x-Q8_0-00002-of-00002.gguf`, 7)]);
    expect(ggufBytes(files, 'Q8_0')).toBe(12);
  });
});

describe('parseArch', () => {
  const config = () => fixture<Record<string, unknown>>('hf/Qwen__Qwen2.5-7B-Instruct.config.json');
  it('reads the structure of the model', () => {
    expect(parseArch(config())).toEqual({ layers: 28, kvHeads: 4, headDim: 128, maxContext: 32768 });
  });
  it('uses the attention heads when the configuration names no key-value heads', () => {
    const { num_key_value_heads: _, ...rest } = config();
    expect(parseArch(rest)).toEqual({ layers: 28, kvHeads: 28, headDim: 128, maxContext: 32768 });
  });
  it('reads the values of a model whose language part is nested', () => {
    expect(parseArch({ model_type: 'gemma3', text_config: config() })).toEqual({ layers: 28, kvHeads: 4, headDim: 128, maxContext: 32768 });
  });
  it('prefers a head dimension the configuration names', () => {
    expect(parseArch({ ...config(), head_dim: 256 })?.headDim).toBe(256);
  });
  it('has no maximum context when the configuration names none', () => {
    const { max_position_embeddings: _, ...rest } = config();
    expect(parseArch(rest)).toEqual({ layers: 28, kvHeads: 4, headDim: 128, maxContext: null });
  });
  it('has no structure when a value is missing or is not a count', () => {
    for (const bad of [0, -1, 1.5, '28', null, undefined]) {
      expect(parseArch({ ...config(), num_hidden_layers: bad })).toBeNull();
      expect(parseArch({ ...config(), num_attention_heads: bad })).toBeNull();
      expect(parseArch({ ...config(), hidden_size: bad })).toBeNull();
    }
    expect(parseArch({ ...config(), num_key_value_heads: 0 })).toBeNull();
    expect(parseArch({ ...config(), hidden_size: 3585 })).toBeNull();
    for (const raw of [null, 'x', [], 5]) expect(parseArch(raw)).toBeNull();
  });
});

describe('dtypeLabel', () => {
  it('names the data type that holds the most parameters', () => {
    expect(dtypeLabel({ BF16: 10, F32: 2 })).toBe('BF16');
    expect(dtypeLabel({ F16: 1, I8: 9 })).toBe('I8');
  });
  it('falls back to a fixed label for a name that is not a data type', () => {
    expect(dtypeLabel({})).toBe('safetensors');
    expect(dtypeLabel({ '<b>x</b>': 5 })).toBe('safetensors');
    expect(dtypeLabel({ 'A very long name': 5 })).toBe('safetensors');
  });
});

describe('makeHfApi', () => {
  type Call = { url: string; headers: Record<string, string> };
  const fakeFetch = (answers: Record<string, { status: number; body?: unknown }>) => {
    const calls: Call[] = [];
    const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, headers: Object.fromEntries(new Headers(init?.headers).entries()) });
      const answer = answers[url] ?? { status: 404 };
      return new Response(answer.body === undefined ? '' : JSON.stringify(answer.body), { status: answer.status });
    }) as typeof fetch;
    return { fetchFn, calls };
  };
  const MODEL_URL = 'https://huggingface.co/api/models/Qwen/Qwen2.5-7B-Instruct?blobs=true';
  const CONFIG_URL = 'https://huggingface.co/Qwen/Qwen2.5-7B-Instruct/resolve/main/config.json';

  it('asks the model API with file sizes and without a token', async () => {
    const { fetchFn, calls } = fakeFetch({ [MODEL_URL]: { status: 200, body: fixture('hf/Qwen__Qwen2.5-7B-Instruct.model.json') } });
    const info = await makeHfApi(fetchFn).model('Qwen/Qwen2.5-7B-Instruct');
    expect(info.params).toBe(7615616512);
    // the name says what the client does, not whose it is
    expect(calls).toEqual([{ url: MODEL_URL, headers: { 'user-agent': 'model-catalog-collector' } }]);
  });
  it('fails with the status when the model API refuses', async () => {
    const { fetchFn } = fakeFetch({ [MODEL_URL]: { status: 429 } });
    const err = await makeHfApi(fetchFn).model('Qwen/Qwen2.5-7B-Instruct').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HfError);
    expect((err as HfError).status).toBe(429);
  });
  it('reads the configuration file', async () => {
    const { fetchFn, calls } = fakeFetch({ [CONFIG_URL]: { status: 200, body: { num_hidden_layers: 28 } } });
    expect(await makeHfApi(fetchFn).config('Qwen/Qwen2.5-7B-Instruct')).toEqual({ num_hidden_layers: 28 });
    expect(calls[0]?.url).toBe(CONFIG_URL);
  });
  it('has no configuration for a repository that withholds it', async () => {
    for (const status of [401, 403, 404]) {
      const { fetchFn } = fakeFetch({ [CONFIG_URL]: { status } });
      expect(await makeHfApi(fetchFn).config('Qwen/Qwen2.5-7B-Instruct')).toBeNull();
    }
  });
  it('fails when the configuration could not be asked for', async () => {
    const { fetchFn } = fakeFetch({ [CONFIG_URL]: { status: 500 } });
    await expect(makeHfApi(fetchFn).config('Qwen/Qwen2.5-7B-Instruct')).rejects.toBeInstanceOf(HfError);
  });
  it('refuses a name that is not a repository id', async () => {
    const { fetchFn, calls } = fakeFetch({});
    await expect(makeHfApi(fetchFn).model('../x')).rejects.toThrow('hf: not a repository id');
    await expect(makeHfApi(fetchFn).config('a/b/../../c')).rejects.toThrow('hf: not a repository id');
    expect(calls).toEqual([]);
  });
});
