import { describe, expect, it } from 'vitest';
import { MODEL_CONFIG, parseModelConfig } from './modelConfig.js';
import { en, ko } from '@spot-monitor/shared';

type Raw = {
  ggufQuants: string[];
  models: Array<{
    repo: string;
    name: string;
    quantized?: Array<{ id: string; label: string; repo: string }>;
    gguf?: { repo: string; quants?: string[] };
  }>;
};

const valid = (): Raw => ({
  ggufQuants: ['Q4_K_M', 'Q8_0'],
  models: [
    {
      repo: 'Qwen/Qwen2.5-7B-Instruct',
      name: 'Qwen2.5 7B Instruct',
      quantized: [{ id: 'awq', label: 'AWQ 4bit', repo: 'Qwen/Qwen2.5-7B-Instruct-AWQ' }],
      gguf: { repo: 'bartowski/Qwen2.5-7B-Instruct-GGUF', quants: ['Q4_K_M'] },
    },
  ],
});

const withModel = (patch: Partial<Raw['models'][number]>): Raw => {
  const raw = valid();
  raw.models[0] = { ...raw.models[0]!, ...patch };
  return raw;
};

describe('the model list in the repository', () => {
  it('passes the rules', () => {
    expect(MODEL_CONFIG.models.length).toBeGreaterThanOrEqual(1);
    expect(MODEL_CONFIG.models.length).toBeLessThanOrEqual(40);
    expect(MODEL_CONFIG.ggufQuants).toEqual(['Q4_K_M', 'Q5_K_M', 'Q6_K', 'Q8_0']);
  });

  it('lists every repository once, base and quantized alike', () => {
    const repos = MODEL_CONFIG.models.flatMap((m) => [m.repo, ...(m.quantized ?? []).map((q) => q.repo), ...(m.gguf ? [m.gguf.repo] : [])]);
    expect(new Set(repos).size).toBe(repos.length);
  });
});

describe('parseModelConfig', () => {
  it('returns a valid list as written', () => {
    expect(parseModelConfig(valid())).toEqual(valid());
  });

  it('accepts a model without quantized repositories', () => {
    const raw = valid();
    raw.models[0] = { repo: 'org/model', name: 'Model' };
    expect(parseModelConfig(raw).models[0]).toEqual({ repo: 'org/model', name: 'Model' });
  });

  it('rejects a repository listed twice', () => {
    const raw = valid();
    raw.models.push({ repo: 'Qwen/Qwen2.5-7B-Instruct', name: 'Again' });
    expect(() => parseModelConfig(raw)).toThrow(/duplicate repo/);
  });

  it('rejects 41 models and an empty list', () => {
    const many = valid();
    many.models = Array.from({ length: 41 }, (_, i) => ({ repo: `org/model-${i}`, name: `Model ${i}` }));
    expect(() => parseModelConfig(many)).toThrow();
    many.models.pop();
    expect(parseModelConfig(many).models).toHaveLength(40);
    expect(() => parseModelConfig({ ...valid(), models: [] })).toThrow();
  });

  it.each(['orig', 'gguf-q4', 'AWQ', 'a b', '', 'x'.repeat(25)])('rejects the version id %j', (id) => {
    expect(() => parseModelConfig(withModel({ quantized: [{ id, label: 'Label', repo: 'org/quant' }] }))).toThrow();
  });

  it('rejects the same version id twice in one model', () => {
    const quantized = [
      { id: 'awq', label: 'AWQ', repo: 'org/a' },
      { id: 'awq', label: 'AWQ 2', repo: 'org/b' },
    ];
    expect(() => parseModelConfig(withModel({ quantized }))).toThrow(/duplicate version id/);
  });

  it.each(['<b>', 'a > b', 'R&D', '', 'x'.repeat(41)])('rejects the label %j', (label) => {
    expect(() => parseModelConfig(withModel({ quantized: [{ id: 'awq', label, repo: 'org/quant' }] }))).toThrow();
  });

  it.each(['<i>Model</i>', 'A & B', '', 'x'.repeat(41)])('rejects the name %j', (name) => {
    expect(() => parseModelConfig(withModel({ name }))).toThrow();
  });

  it.each(['no-slash', 'a/b/c', '../etc', ' org/model', 'org/model?x=1', '-org/model', 'org/', '/model', 'org/mo del', 'org/..', 'org/a..b'])(
    'rejects the repository %j',
    (repo) => {
      expect(() => parseModelConfig(withModel({ repo }))).toThrow();
      expect(() => parseModelConfig(withModel({ gguf: { repo } }))).toThrow();
      expect(() => parseModelConfig(withModel({ quantized: [{ id: 'awq', label: 'AWQ', repo }] }))).toThrow();
    },
  );

  it.each(['Q4-K', 'Q', 'Q4 K', 'x'.repeat(13), ''])('rejects the quantization name %j', (quant) => {
    expect(() => parseModelConfig({ ...valid(), ggufQuants: [quant] })).toThrow();
    expect(() => parseModelConfig(withModel({ gguf: { repo: 'org/gguf', quants: [quant] } }))).toThrow();
  });

  it('rejects a document that is not a list of models', () => {
    expect(() => parseModelConfig(null)).toThrow();
    expect(() => parseModelConfig({ models: 'x' })).toThrow();
  });
});

// The chat panel offers a question about one model by its id. A model that leaves the list, or an
// example that is reworded, is seen here and not by a visitor who presses the example.
describe('the model the third example question of the chat names', () => {
  it.each([
    ['ko', ko['chat.example.3']],
    ['en', en['chat.example.3']],
  ])('is one of the configured models (%s)', (_lang, text) => {
    const named = /[\w.-]+\/[\w.-]+/.exec(text)?.[0];
    expect(named, text).toBeDefined();
    expect(MODEL_CONFIG.models.map((model) => model.repo)).toContain(named);
  });

  it('is the same model in both languages', () => {
    const id = /[\w.-]+\/[\w.-]+/;
    expect(id.exec(ko['chat.example.3'])?.[0]).toBe(id.exec(en['chat.example.3'])?.[0]);
  });
});
