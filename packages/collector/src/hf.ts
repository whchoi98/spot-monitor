import type { ModelArch } from '@spot-monitor/shared';

// Reads of the Hugging Face API, without a token. Only numbers and the names of files leave this
// module, and the file names are used for matching alone: no text from Hugging Face is stored.

export interface HfFile {
  name: string;
  /** null when the answer has no usable size for the file */
  size: number | null;
}

export interface HfModelInfo {
  id: string;
  gated: boolean;
  params: number | null;
  /** parameters per data type, for the label of the original weights */
  dtypes: Record<string, number>;
  files: HfFile[];
}

/** An answer of Hugging Face with a status other than 200. */
export class HfError extends Error {
  constructor(readonly status: number) {
    super(`status ${status}`);
    this.name = 'HfError';
  }
}

export interface HfApi {
  /** Fails with HfError for a refusal; a repository that does not exist is refused with 401. */
  model(repo: string): Promise<HfModelInfo>;
  /** config.json of the repository; null when it is withheld (a gated repository) or not there. */
  config(repo: string): Promise<unknown | null>;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const count = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : null);

/** Keeps the fields the catalog is built from. Throws when the answer is not a model. */
export function parseHfModel(raw: unknown): HfModelInfo {
  if (!isRecord(raw) || typeof raw['id'] !== 'string') throw new Error('hf: unexpected model answer');
  const safetensors = isRecord(raw['safetensors']) ? raw['safetensors'] : {};
  const gguf = isRecord(raw['gguf']) ? raw['gguf'] : {};
  const dtypes: Record<string, number> = {};
  if (isRecord(safetensors['parameters'])) {
    for (const [name, value] of Object.entries(safetensors['parameters'])) {
      const n = count(value);
      if (n !== null) dtypes[name] = n;
    }
  }
  const files: HfFile[] = [];
  if (Array.isArray(raw['siblings'])) {
    for (const sibling of raw['siblings']) {
      if (!isRecord(sibling) || typeof sibling['rfilename'] !== 'string') continue;
      const size = sibling['size'];
      files.push({ name: sibling['rfilename'], size: typeof size === 'number' && Number.isInteger(size) && size >= 0 ? size : null });
    }
  }
  return {
    id: raw['id'],
    // false, "auto" or "manual"
    gated: raw['gated'] !== undefined && raw['gated'] !== false,
    params: count(safetensors['total']) ?? count(gguf['total']),
    dtypes,
    files,
  };
}

/** The sum of a list of sizes; null when the list is empty, a size is not known, or the sum is 0. */
function total(files: HfFile[]): number | null {
  let sum = 0;
  for (const f of files) {
    if (f.size === null) return null;
    sum += f.size;
  }
  return sum > 0 ? sum : null;
}

const SHARD = /-(\d{5})-of-(\d{5})\.safetensors$/;

/**
 * Whether a split file has all its parts: no number twice, the numbers run on without a gap, and
 * they are 1 to the total, or from zero: 0 to the total less one, or 0 to the total (some
 * repositories write the last number in the place of the count).
 */
function wholeSet(set: { total: number; parts: Set<number>; files: number }): boolean {
  if (set.files !== set.parts.size) return false;
  const first = Math.min(...set.parts);
  const last = Math.max(...set.parts);
  if (last - first + 1 !== set.parts.size) return false;
  return first === 1 ? last === set.total : first === 0 && (last === set.total - 1 || last === set.total);
}

/**
 * The size of the safetensors weights: the files at the top of the repository, or those in
 * folders when the top has none (a folder beside top-level weights holds another copy or
 * another format). Null when there is none, a size is not known, or the list lacks a shard of a
 * split file: a sum without one would read as a smaller model. A single file beside a complete
 * split file of the same name is a copy of it, so the larger of the two counts once.
 */
export function safetensorsBytes(files: HfFile[]): number | null {
  const weights = files.filter((f) => f.name.toLowerCase().endsWith('.safetensors'));
  const top = weights.filter((f) => !f.name.includes('/'));
  const counted = top.length > 0 ? top : weights;
  const sets = new Map<string, { stem: string; total: number; parts: Set<number>; files: number; bytes: number }>();
  const singles: Array<{ stem: string; bytes: number }> = [];
  for (const f of counted) {
    if (f.size === null) return null;
    const name = f.name.toLowerCase();
    const shard = SHARD.exec(name);
    if (!shard) {
      singles.push({ stem: name.slice(0, -'.safetensors'.length), bytes: f.size });
      continue;
    }
    const stem = name.slice(0, shard.index);
    const key = `${stem}|${shard[2]}`;
    const set = sets.get(key) ?? { stem, total: Number(shard[2]), parts: new Set<number>(), files: 0, bytes: 0 };
    set.parts.add(Number(shard[1]));
    set.files += 1;
    set.bytes += f.size;
    sets.set(key, set);
  }
  let sum = 0;
  const split = new Map<string, number>();
  for (const set of sets.values()) {
    if (!wholeSet(set)) return null;
    sum += set.bytes;
    split.set(set.stem, (split.get(set.stem) ?? 0) + set.bytes);
  }
  for (const single of singles) {
    const copy = split.get(single.stem);
    if (copy === undefined) sum += single.bytes;
    else if (single.bytes > copy) {
      sum += single.bytes - copy;
      split.set(single.stem, single.bytes);
    }
  }
  return sum > 0 ? sum : null;
}

const SPLIT = /-(\d{5})-of-(\d{5})$/;

/**
 * The size of one GGUF quantization: the files whose name ends with the quantization name
 * ('Q6_K' does not match 'x-Q6_K_L'), in any folder and any case. Repositories hold auxiliary
 * files that end the same way (a vision projector, a draft model) and can hold one quantization
 * both as a single file and as split parts, so every single file and every set of split parts in
 * a folder is a candidate of its own and the largest complete one counts: copies are never added
 * up, and the order of the list does not matter. Null when the repository has no such file, no
 * candidate has all its parts, or a size is not known.
 */
export function ggufBytes(files: HfFile[], quant: string): number | null {
  const wanted = quant.toLowerCase();
  const candidates: number[] = [];
  const sets = new Map<string, { total: number; sizes: Map<number, number> }>();
  for (const f of files) {
    const path = f.name.toLowerCase();
    const cut = path.lastIndexOf('/') + 1;
    const base = path.slice(cut);
    if (!base.endsWith('.gguf') || base.startsWith('mmproj')) continue;
    const name = base.slice(0, -'.gguf'.length);
    const split = SPLIT.exec(name);
    const stem = split ? name.slice(0, split.index) : name;
    if (stem !== wanted && !['-', '.', '_'].some((sep) => stem.endsWith(`${sep}${wanted}`))) continue;
    // a size that is not known could be the largest: no answer is better than a wrong one
    if (f.size === null) return null;
    if (!split) {
      candidates.push(f.size);
      continue;
    }
    const key = `${path.slice(0, cut)}${stem}|${split[2]}`;
    const set = sets.get(key) ?? { total: Number(split[2]), sizes: new Map<number, number>() };
    set.sizes.set(Number(split[1]), f.size);
    sets.set(key, set);
  }
  for (const set of sets.values()) {
    if (set.sizes.size !== set.total) continue;
    let sum = 0;
    for (const size of set.sizes.values()) sum += size;
    candidates.push(sum);
  }
  const best = Math.max(0, ...candidates);
  return best > 0 ? best : null;
}

/**
 * The structure values of a config.json: layers, key-value heads (the attention heads when the
 * model has no grouped attention), head dimension (hidden size / attention heads unless named)
 * and the longest context. A model with a nested language part keeps them in text_config.
 */
export function parseArch(config: unknown): ModelArch | null {
  if (!isRecord(config)) return null;
  const source = isRecord(config['text_config']) && count(config['num_hidden_layers']) === null ? config['text_config'] : config;
  const layers = count(source['num_hidden_layers']);
  const heads = count(source['num_attention_heads']);
  const hidden = count(source['hidden_size']);
  if (layers === null || heads === null || hidden === null) return null;
  const kvHeads = source['num_key_value_heads'] === undefined ? heads : count(source['num_key_value_heads']);
  const headDim = source['head_dim'] === undefined ? (hidden % heads === 0 ? hidden / heads : null) : count(source['head_dim']);
  if (kvHeads === null || headDim === null) return null;
  return { layers, kvHeads, headDim, maxContext: count(source['max_position_embeddings']) };
}

const DTYPE = /^[A-Z][A-Z0-9]{1,7}$/;

/** The data type with the most parameters ('BF16'). A name that is not a data type gives a fixed label, so no free text is stored. */
export function dtypeLabel(dtypes: Record<string, number>): string {
  let best: string | null = null;
  for (const [name, n] of Object.entries(dtypes)) {
    if (best === null || n > (dtypes[best] ?? 0)) best = name;
  }
  return best !== null && DTYPE.test(best) ? best : 'safetensors';
}

const REPO = /^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9._-]+$/;
const HOST = 'https://huggingface.co';
const TIMEOUT_MS = 30_000;

/** The Hugging Face API over fetch: no token, a client name that says what it does and not whose it is, 30 seconds per request. */
export function makeHfApi(fetchFn: typeof fetch = fetch): HfApi {
  const get = (repo: string, url: (repo: string) => string): Promise<Response> => {
    if (!REPO.test(repo) || repo.includes('..')) return Promise.reject(new Error('hf: not a repository id'));
    return fetchFn(url(repo), { headers: { 'user-agent': 'model-catalog-collector' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  };
  return {
    async model(repo) {
      const res = await get(repo, (r) => `${HOST}/api/models/${r}?blobs=true`);
      if (res.status !== 200) throw new HfError(res.status);
      return parseHfModel(await res.json());
    },
    async config(repo) {
      const res = await get(repo, (r) => `${HOST}/${r}/resolve/main/config.json`);
      if (res.status === 401 || res.status === 403 || res.status === 404) return null;
      if (res.status !== 200) throw new HfError(res.status);
      return res.json();
    },
  };
}
