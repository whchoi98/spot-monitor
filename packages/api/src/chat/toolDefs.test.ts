import { REGIONS, TOOL_NAMES, type ToolName } from '@spot-monitor/shared';
import { describe, expect, it } from 'vitest';
import { TOOL_INPUT, toolDefinitions } from './toolDefs.js';

type Schema = { type?: string; properties?: Record<string, Schema>; required?: string[]; additionalProperties?: unknown; items?: Schema; enum?: unknown[]; description?: string };

/** every schema object in a tool definition, the tool's own input schema first */
function walk(schema: Schema, visit: (s: Schema) => void): void {
  visit(schema);
  for (const child of Object.values(schema.properties ?? {})) walk(child, visit);
  if (schema.items) walk(schema.items, visit);
}

/** the parameters of a tool that an input may leave out, in the order of the schema */
function optionalOf(tool: { input_schema: unknown }): string[] {
  const schema = tool.input_schema as Schema;
  return Object.keys(schema.properties ?? {}).filter((name) => !(schema.required ?? []).includes(name));
}

const REGION = REGIONS[2]?.code ?? '';
/** an input every schema accepts, for the tools that need one */
const VALID: Record<ToolName, Record<string, unknown>> = {
  search_instances: {},
  get_instance: { type: 'g6.xlarge' },
  compare_instances: { types: ['m7g.xlarge', 'm7g.2xlarge'] },
  get_history: { type: 'g6.xlarge', region: REGION, metric: 'price' },
  find_gpu_for_model: { model: 'Qwen/Qwen2.5-7B-Instruct' },
  list_models: {},
  get_forecast: { type: 'g6.xlarge', region: REGION },
};

describe('toolDefinitions', () => {
  it('gives the seven tools in the order of TOOL_NAMES', () => {
    expect(toolDefinitions().map((t) => t.name)).toEqual([...TOOL_NAMES]);
  });
  it('gives the same bytes on every call: the definitions are the start of the cached prefix', () => {
    expect(JSON.stringify(toolDefinitions())).toBe(JSON.stringify(toolDefinitions()));
    expect(toolDefinitions()).not.toBe(toolDefinitions());
  });
  it('marks a tool strict only while it has at most one optional parameter', () => {
    // Strict output writes the keys in the order of the schema, the required ones first. A model that
    // has written a later optional key cannot go back to an earlier one, so a second condition of the
    // question is lost. Measured on 2026-12-21 with a search for GPU types in Seoul: mode came and
    // regions never did with strict (0 of 6), both came without it (6 of 6).
    for (const tool of toolDefinitions()) {
      expect(tool.strict === true, tool.name).toBe(optionalOf(tool).length <= 1);
      // a tool that is not strict has no strict key at all: that is the definition the measurement ran on
      if (tool.strict !== true) expect(tool, tool.name).not.toHaveProperty('strict');
    }
    expect(toolDefinitions().filter((t) => t.strict !== true).map((t) => t.name)).toEqual(['search_instances', 'find_gpu_for_model']);
  });
  it('requires the parameters it required before: the sort order and the period stay required', () => {
    // the definitions the measurement ran on had them required, and each has a natural value the description names
    expect(Object.fromEntries(toolDefinitions().map((t) => [t.name, (t.input_schema as Schema).required]))).toEqual({
      search_instances: ['sort'],
      get_instance: ['type'],
      compare_instances: ['types'],
      get_history: ['type', 'region', 'metric', 'days'],
      find_gpu_for_model: ['model'],
      list_models: [],
      get_forecast: ['type', 'region'],
    });
  });
  it('closes every object and requires only names that exist', () => {
    for (const tool of toolDefinitions()) {
      walk(tool.input_schema as Schema, (s) => {
        if (s.type !== 'object') return;
        expect(s.additionalProperties, tool.name).toBe(false);
        expect(Array.isArray(s.required), tool.name).toBe(true);
        for (const name of s.required ?? []) expect(Object.keys(s.properties ?? {}), tool.name).toContain(name);
      });
    }
  });
  it('uses only the schema keywords strict tool use accepts, also in a tool that is not strict: its limits stay in words and in TOOL_INPUT', () => {
    const refused = ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf', 'minLength', 'maxLength', 'maxItems', 'uniqueItems', 'oneOf', 'not', 'anyOf'];
    for (const tool of toolDefinitions()) {
      walk(tool.input_schema as Schema, (s) => {
        for (const keyword of refused) expect(Object.keys(s), `${tool.name} ${keyword}`).not.toContain(keyword);
        const minItems = (s as { minItems?: number }).minItems;
        if (minItems !== undefined) expect([0, 1], tool.name).toContain(minItems);
      });
    }
  });
  it('stays within 24 optional parameters over the strict tools, the limit of strict tool use', () => {
    const optional = toolDefinitions().filter((t) => t.strict === true).flatMap(optionalOf);
    expect(optional.length).toBeLessThanOrEqual(24);
    expect(optional).toEqual(['regions', 'region', 'query']);
  });
  it('describes every tool and every parameter in English', () => {
    for (const tool of toolDefinitions()) {
      expect(tool.description?.length ?? 0, tool.name).toBeGreaterThan(40);
      expect(tool.description, tool.name).toMatch(/^[\x20-\x7e]+$/);
      for (const [name, s] of Object.entries((tool.input_schema as Schema).properties ?? {})) {
        expect(s.description?.length ?? 0, `${tool.name}.${name}`).toBeGreaterThan(10);
        expect(s.description, `${tool.name}.${name}`).toMatch(/^[\x20-\x7e]+$/);
      }
    }
  });
  it('lists the region codes of regions.json wherever a region is asked for, and no others', () => {
    const codes = REGIONS.map((r) => r.code);
    let seen = 0;
    for (const tool of toolDefinitions()) {
      const { properties = {} } = tool.input_schema as Schema;
      for (const [name, s] of Object.entries(properties)) {
        if (name === 'region') expect(s.enum, tool.name).toEqual(codes);
        else if (name === 'regions') expect(s.items?.enum, tool.name).toEqual(codes);
        else continue;
        seen++;
      }
    }
    expect(seen).toBe(6);
  });
  it('names the city of every region wherever a region is asked for, so that a question about Seoul reaches the region code', () => {
    for (const tool of toolDefinitions()) {
      for (const [name, s] of Object.entries((tool.input_schema as Schema).properties ?? {})) {
        if (name !== 'region' && name !== 'regions') continue;
        for (const r of REGIONS) expect(s.description, `${tool.name}.${name}`).toContain(`${r.code} is ${r.en}`);
      }
    }
  });
  it('says model files and never weights in what the model reads: a Korean answer translates the word', () => {
    // open-weight is the name of the kind of model and stays
    expect(JSON.stringify(toolDefinitions()).replace(/open-weight/gi, '')).not.toMatch(/\bweights?\b/i);
    const find = toolDefinitions().find((t) => t.name === 'find_gpu_for_model');
    expect(((find?.input_schema ?? {}) as Schema).properties?.['variant']?.description).toContain('Leave out for the original model files');
  });
  it('tells the model to leave a condition out instead of sending a placeholder', () => {
    const search = toolDefinitions().find((t) => t.name === 'search_instances');
    expect(search?.description).toContain('Send only the conditions the question states');
    const { properties = {} } = (search?.input_schema ?? {}) as Schema;
    for (const name of ['maxPrice', 'minScore', 'maxInterruption']) expect(properties[name]?.description, name).toContain('Leave out');
  });
  it('names the same parameters as the schema that checks the input', () => {
    for (const tool of toolDefinitions()) {
      const shape = (TOOL_INPUT[tool.name as ToolName] as unknown as { shape: Record<string, unknown> }).shape;
      expect(Object.keys((tool.input_schema as Schema).properties ?? {}).sort(), tool.name).toEqual(Object.keys(shape).sort());
    }
  });
});

describe('TOOL_INPUT', () => {
  it('has a schema for each tool that takes its smallest input', () => {
    expect(Object.keys(TOOL_INPUT).sort()).toEqual([...TOOL_NAMES].sort());
    for (const name of TOOL_NAMES) expect(TOOL_INPUT[name].safeParse(VALID[name]).success, name).toBe(true);
  });
  it('refuses a field it does not know, in every schema', () => {
    for (const name of TOOL_NAMES) expect(TOOL_INPUT[name].safeParse({ ...VALID[name], drop: 'table' }).success, name).toBe(false);
  });
  it('refuses limit 1000 and limit 0, and takes 1 to 20', () => {
    for (const name of ['search_instances', 'find_gpu_for_model'] as const) {
      for (const limit of [1000, 21, 0, -1, 1.5, '10']) expect(TOOL_INPUT[name].safeParse({ ...VALID[name], limit }).success, `${name} ${limit}`).toBe(false);
      for (const limit of [1, 20]) expect(TOOL_INPUT[name].safeParse({ ...VALID[name], limit }).success, `${name} ${limit}`).toBe(true);
    }
  });
  it('refuses the region zz wherever a region is asked for', () => {
    expect(TOOL_INPUT.search_instances.safeParse({ regions: ['zz'] }).success).toBe(false);
    expect(TOOL_INPUT.search_instances.safeParse({ regions: [REGION, 'zz'] }).success).toBe(false);
    expect(TOOL_INPUT.get_instance.safeParse({ type: 'g6.xlarge', regions: ['zz'] }).success).toBe(false);
    expect(TOOL_INPUT.compare_instances.safeParse({ ...VALID.compare_instances, region: 'zz' }).success).toBe(false);
    expect(TOOL_INPUT.get_history.safeParse({ ...VALID.get_history, region: 'zz' }).success).toBe(false);
    expect(TOOL_INPUT.find_gpu_for_model.safeParse({ ...VALID.find_gpu_for_model, regions: ['zz'] }).success).toBe(false);
    expect(TOOL_INPUT.get_forecast.safeParse({ type: 'g6.xlarge', region: 'zz' }).success).toBe(false);
  });
  it('takes one to four regions, each once', () => {
    const codes = REGIONS.map((r) => r.code);
    expect(TOOL_INPUT.search_instances.safeParse({ regions: codes }).success).toBe(true);
    expect(TOOL_INPUT.search_instances.safeParse({ regions: [] }).success).toBe(false);
    expect(TOOL_INPUT.search_instances.safeParse({ regions: [...codes, REGION] }).success).toBe(false);
  });
  it('fills the defaults of the plan', () => {
    expect(TOOL_INPUT.search_instances.parse({})).toEqual({ limit: 10 });
    expect(TOOL_INPUT.get_history.parse(VALID.get_history)).toMatchObject({ days: 7 });
    expect(TOOL_INPUT.find_gpu_for_model.parse(VALID.find_gpu_for_model)).toMatchObject({ onlyFit: true, limit: 10 });
  });
  it('checks the numbers of search_instances', () => {
    const ok = { vcpuMin: 8, vcpuMax: 16, memGiBMin: 32, memGiBMax: 64.5, gpuMemGiBMin: 24, maxPrice: 0.25, minScore: 7, maxInterruption: 10, sort: 'vcpuPrice', mode: 'gpu', arch: 'arm64' };
    expect(TOOL_INPUT.search_instances.safeParse(ok).success).toBe(true);
    for (const bad of [
      { vcpuMin: -1 }, { vcpuMax: -4 }, { vcpuMin: 2.5 }, { memGiBMin: -1 }, { memGiBMin: 0.05 }, { maxPrice: -1 }, { minScore: -1 }, { minScore: 11 }, { minScore: 7.5 },
      { maxInterruption: 7 }, { maxInterruption: 25 }, { sort: 'type' }, { sort: 'cheapest' }, { mode: 'cpu' }, { arch: 'x86' }, { family: 'M7G' }, { family: 'm7g.xlarge' },
      { family: '' }, { gpuModel: '' }, { gpuModel: 'x'.repeat(41) }, { vcpuMin: Number.NaN }, { maxPrice: Number.POSITIVE_INFINITY },
    ]) {
      expect(TOOL_INPUT.search_instances.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });
  it('reads a bound of 0 as no bound: the model sends 0 for a condition the question does not have', () => {
    // Measured on 2026-12-21: 7 of 12 searches carried minScore 0 or maxPrice 0. A refusal costs one of the three model calls.
    expect(TOOL_INPUT.search_instances.parse({ sort: 'price', vcpuMin: 0, vcpuMax: 0, memGiBMin: 0, memGiBMax: 0, gpuMemGiBMin: 0, maxPrice: 0, minScore: 0 })).toEqual({ sort: 'price', limit: 10 });
    expect(TOOL_INPUT.search_instances.parse({ vcpuMin: 8, vcpuMax: 0, minScore: 0 })).toEqual({ vcpuMin: 8, limit: 10 });
    // a zero that was read as no bound is not there for the tool: gpuMemGiBMin 0 must not turn the search into a GPU search
    expect(TOOL_INPUT.search_instances.parse({ gpuMemGiBMin: 0 }).gpuMemGiBMin).toBeUndefined();
  });
  it('takes an instance type only in the form family.size', () => {
    for (const type of ['g6.xlarge', 'm7g.2xlarge', 'u-6tb1.metal', 'p5.48xlarge']) expect(TOOL_INPUT.get_instance.safeParse({ type }).success, type).toBe(true);
    for (const type of ['../x', 'g6', 'G6.xlarge', 'g6.xlarge; rm', '', 'a'.repeat(40) + '.x', 5]) expect(TOOL_INPUT.get_instance.safeParse({ type }).success, String(type)).toBe(false);
    expect(TOOL_INPUT.get_forecast.safeParse({ type: '../x', region: REGION }).success).toBe(false);
    expect(TOOL_INPUT.get_history.safeParse({ ...VALID.get_history, type: 'x' }).success).toBe(false);
  });
  it('takes two to four types to compare, each once', () => {
    const types = ['m7g.medium', 'm7g.xlarge', 'm7g.2xlarge', 'g6.xlarge', 'g6e.4xlarge'];
    expect(TOOL_INPUT.compare_instances.safeParse({ types: types.slice(0, 4) }).success).toBe(true);
    expect(TOOL_INPUT.compare_instances.safeParse({ types: types.slice(0, 1) }).success).toBe(false);
    expect(TOOL_INPUT.compare_instances.safeParse({ types }).success).toBe(false);
    expect(TOOL_INPUT.compare_instances.safeParse({ types: ['g6.xlarge', 'g6.xlarge'] }).success).toBe(false);
  });
  it('takes only the periods and metrics get_history has', () => {
    for (const days of [1, 7, 30, 90]) expect(TOOL_INPUT.get_history.safeParse({ ...VALID.get_history, days }).success, String(days)).toBe(true);
    for (const days of [0, 14, 365, '7']) expect(TOOL_INPUT.get_history.safeParse({ ...VALID.get_history, days }).success, String(days)).toBe(false);
    expect(TOOL_INPUT.get_history.safeParse({ ...VALID.get_history, metric: 'score' }).success).toBe(true);
    expect(TOOL_INPUT.get_history.safeParse({ ...VALID.get_history, metric: 'interruption' }).success).toBe(false);
  });
  it('checks the numbers and texts of find_gpu_for_model and list_models', () => {
    const base = VALID.find_gpu_for_model;
    expect(TOOL_INPUT.find_gpu_for_model.safeParse({ ...base, variant: 'gguf-q4_k_m', context: 256, concurrency: 64, onlyFit: false }).success).toBe(true);
    expect(TOOL_INPUT.find_gpu_for_model.safeParse({ ...base, context: 1_048_576, concurrency: 1 }).success).toBe(true);
    for (const bad of [{ context: 255 }, { context: 1_048_577 }, { context: 8192.5 }, { concurrency: 0 }, { concurrency: 65 }, { onlyFit: 'yes' }, { variant: '' }, { variant: 'x'.repeat(81) }, { model: '' }, { model: 'x'.repeat(121) }]) {
      expect(TOOL_INPUT.find_gpu_for_model.safeParse({ ...base, ...bad }).success, JSON.stringify(bad)).toBe(false);
    }
    expect(TOOL_INPUT.list_models.safeParse({ query: 'q'.repeat(40) }).success).toBe(true);
    expect(TOOL_INPUT.list_models.safeParse({ query: 'q'.repeat(41) }).success).toBe(false);
    expect(TOOL_INPUT.list_models.safeParse({ query: '' }).success).toBe(false);
  });
});
