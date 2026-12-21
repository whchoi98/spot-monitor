import type Anthropic from '@anthropic-ai/sdk';
import { CHAT, REGIONS, type ToolName } from '@spot-monitor/shared';
import { z } from 'zod';

// The seven tools of the chat, twice: as the definitions the model is given and as the schemas
// that check what the model sends back. Strict tool use takes a JSON Schema without numeric or
// length limits, so the definitions say the limits in words and the schemas enforce them. A tool
// with more than one optional parameter is not strict (see `tool`): its input is checked by the
// schemas alone, and an input they refuse goes back to the model as an error it can correct.

const REGION_CODES = REGIONS.map((r) => r.code);
const DEFAULT_ROWS = 10;
const MAX_CONTEXT = 1_048_576;

const unique = (list: readonly string[]): boolean => new Set(list).size === list.length;
const ordered = (min: number | undefined, max: number | undefined): boolean => min === undefined || max === undefined || min <= max;
const memory = (gib: number): boolean => gib === 0 || gib >= 0.1;

const region = z.enum(REGION_CODES);
const regions = z.array(region).min(1).max(REGION_CODES.length).refine(unique, 'a region is named twice');
/** family.size in lower case, as the catalog writes a type */
const type = z.string().regex(/^[a-z0-9-]{1,20}\.[a-z0-9-]{1,20}$/, 'not an instance type such as g6.xlarge');
const rows = z.number().int().min(1).max(CHAT.maxRows).default(DEFAULT_ROWS);
/**
 * A lower or an upper bound of a search. 0 is read as no bound and is gone from the checked input:
 * the model sends it for a condition the question does not have (measured on 2026-12-21, 7 of 12
 * searches), no real condition is 0, and a refusal would cost one of the three model calls.
 */
const bound = (limits: z.ZodNumber) => limits.optional().transform((value) => (value === 0 ? undefined : value));

/**
 * What each tool takes. Every schema refuses a field it does not know, and a number outside its
 * range is an error, never a value cut to fit.
 */
export const TOOL_INPUT = {
  search_instances: z
    .strictObject({
      regions: regions.optional(),
      mode: z.enum(['general', 'gpu']).optional(),
      family: z.string().regex(/^[a-z0-9-]{1,20}$/, 'not an instance family such as m7g').optional(),
      gpuModel: z.string().min(1).max(40).optional(),
      vcpuMin: bound(z.number().int().min(0).max(10_000)),
      vcpuMax: bound(z.number().int().min(0).max(10_000)),
      memGiBMin: bound(z.number().min(0).max(100_000).refine(memory, 'less than 0.1 GiB')),
      memGiBMax: bound(z.number().min(0).max(100_000).refine(memory, 'less than 0.1 GiB')),
      gpuMemGiBMin: bound(z.number().int().min(0).max(99_999)),
      arch: z.enum(['x86_64', 'arm64']).optional(),
      maxPrice: bound(z.number().min(0).max(100_000)),
      minScore: bound(z.number().int().min(0).max(10)),
      maxInterruption: z.union([z.literal(5), z.literal(10), z.literal(15), z.literal(20)]).optional(),
      sort: z.enum(['price', 'vcpuPrice', 'stable', 'score', 'savings']).optional(),
      limit: rows,
    })
    .refine((v) => ordered(v.vcpuMin, v.vcpuMax), 'vcpuMin is larger than vcpuMax')
    .refine((v) => ordered(v.memGiBMin, v.memGiBMax), 'memGiBMin is larger than memGiBMax'),
  get_instance: z.strictObject({ type, regions: regions.optional() }),
  compare_instances: z.strictObject({ types: z.array(type).min(2).max(4).refine(unique, 'a type is named twice'), region: region.optional() }),
  get_history: z.strictObject({
    type,
    region,
    metric: z.enum(['price', 'score']),
    days: z.union([z.literal(1), z.literal(7), z.literal(30), z.literal(90)]).default(7),
  }),
  find_gpu_for_model: z.strictObject({
    model: z.string().min(1).max(120),
    variant: z.string().min(1).max(80).optional(),
    context: z.number().int().min(256).max(MAX_CONTEXT).optional(),
    concurrency: z.number().int().min(1).max(64).optional(),
    regions: regions.optional(),
    onlyFit: z.boolean().default(true),
    limit: rows,
  }),
  list_models: z.strictObject({ query: z.string().min(1).max(40).optional() }),
  get_forecast: z.strictObject({ type, region }),
} satisfies Record<ToolName, z.ZodType>;

/** The checked input of a tool, with its defaults filled in. */
export type ToolInput<N extends ToolName> = z.output<(typeof TOOL_INPUT)[N]>;

type Property = { type: 'string' | 'integer' | 'number' | 'boolean'; description: string; enum?: Array<string | number> } | { type: 'array'; description: string; items: { type: 'string'; enum?: string[] } };

const text = (description: string): Property => ({ type: 'string', description });
const choice = (values: readonly string[], description: string): Property => ({ type: 'string', enum: [...values], description });
const whole = (description: string): Property => ({ type: 'integer', description });
/** The city of each code: a question says Seoul, the tool takes ap-northeast-2. */
const REGION_NAMES = `${REGIONS.map((r) => `${r.code} is ${r.en}`).join(', ')}.`;
const regionOf = (description: string): Property => choice(REGION_CODES, `${description} ${REGION_NAMES}`);
const regionList = (description: string): Property => ({ type: 'array', items: { type: 'string', enum: [...REGION_CODES] }, description: `${description} ${REGION_NAMES}` });

const TYPE = 'Instance type in lower case as family.size, for example g6.xlarge.';
const ROWS = `Rows to return, a whole number from 1 to ${CHAT.maxRows}. Default ${DEFAULT_ROWS}.`;

/**
 * One tool definition. strict makes the model's input always fit the schema, so a call is never
 * lost to a malformed input, and it also fixes the order of the keys: the required ones first,
 * then the optional ones in the order of the schema. A model that has written a later optional key
 * cannot go back to an earlier one, so with two optional conditions one is lost. Measured on
 * 2026-12-21 with a search for GPU types in Seoul: `mode` came and `regions` never did with strict
 * (0 of 6 inputs), both came without it (6 of 6). So a tool is strict only while it has at most one
 * optional parameter; the others are sent without the key, and TOOL_INPUT is their check.
 * The sort order and the period stay required: each has a natural value its description names.
 */
function tool(name: ToolName, description: string, properties: Record<string, Property>, required: string[]): Anthropic.Tool {
  const input_schema = { type: 'object' as const, properties, required, additionalProperties: false };
  const optional = Object.keys(properties).length - required.length;
  return optional > 1 ? { name, description, input_schema } : { name, description, strict: true, input_schema };
}

/**
 * The tools as the model is given them, in the order of TOOL_NAMES. Every call returns new
 * objects with the same bytes: the definitions are the first part of the cached prefix.
 */
export function toolDefinitions(): Anthropic.Tool[] {
  return [
    tool(
      'search_instances',
      'Search the collected Spot status for instance types that meet conditions (size, architecture, GPU, price, placement score, interruption frequency). ' +
        `Returns up to ${CHAT.maxRows} rows, one per type and region, each with the cheapest Availability Zone of that region. ` +
        'Call this when the user asks which types fit a need, or which are the cheapest, the most stable or the easiest to get. ' +
        'Send only the conditions the question states and leave every other field out: a field left out is not filtered. ' +
        'For a type the user already named, call get_instance or compare_instances instead.',
      {
        sort: choice(
          ['price', 'vcpuPrice', 'stable', 'score', 'savings'],
          'Order of the rows. Use price unless the user asks for another order: vcpuPrice is the price per vCPU, stable puts the lowest interruption frequency first, ' +
            'score the highest placement score first, savings the largest discount from On-Demand first.',
        ),
        regions: regionList('Regions to search. Set it when the question names a region or a city, leave out to search all four.'),
        mode: choice(['general', 'gpu'], 'general lists types without a GPU and is the default; gpu lists GPU types. Setting gpuModel or gpuMemGiBMin searches GPU types.'),
        family: text('Instance family in lower case, for example m7g or g6e. Only types of this family are listed.'),
        gpuModel: text('Name of a GPU or a part of it, for example L4, A10G or H100. Only types with that GPU are listed.'),
        vcpuMin: whole('Least number of vCPUs, a whole number from 1.'),
        vcpuMax: whole('Largest number of vCPUs, a whole number from 1.'),
        memGiBMin: { type: 'number', description: 'Least memory in GiB.' },
        memGiBMax: { type: 'number', description: 'Largest memory in GiB.' },
        gpuMemGiBMin: whole('Least GPU memory of the instance in GiB, all its GPUs together, a whole number.'),
        arch: choice(['x86_64', 'arm64'], 'CPU architecture. Leave out for either.'),
        maxPrice: { type: 'number', description: 'Highest Spot price in USD per hour, compared with the cheapest Availability Zone of each region. Leave out unless the question gives a price ceiling.' },
        minScore: whole('Lowest placement score to keep, a whole number from 1 to 10. Types without a collected score are left out. Leave out unless the question asks for a minimum score.'),
        maxInterruption: {
          type: 'integer',
          enum: [5, 10, 15, 20],
          description: 'Highest interruption frequency to keep, in percent: 5 keeps types under 5%, 10 keeps types up to 10%, and so on. Types without a value are left out. Leave out unless the question limits the interruption frequency.',
        },
        limit: whole(ROWS),
      },
      ['sort'],
    ),
    tool(
      'get_instance',
      'Return the specification of one instance type and its Spot status in each region: the Spot price of each Availability Zone, the On-Demand price, the discount, ' +
        'the interruption frequency, the placement score and the 24-hour survival estimate. Call this when the user asks about one named type.',
      { type: text(TYPE), regions: regionList('Regions to read. Leave out to read all four.') },
      ['type'],
    ),
    tool(
      'compare_instances',
      'Return the Spot status of two to four named instance types side by side. With region, every type is read in that region; without it, each type is read in its cheapest region. ' +
        'Call this when the user asks to compare named types.',
      {
        types: { type: 'array', items: { type: 'string' }, description: 'Two to four instance types in lower case as family.size, each once.' },
        region: regionOf('Region to compare in. Leave out to read each type in its cheapest region.'),
      },
      ['types'],
    ),
    tool(
      'get_history',
      'Return a summary of the Spot price history or the placement score history of one type in one region: minimum, maximum, average, first and last value, ' +
        'the change over the period and a shortened series. Call this when the user asks how a price or a score has moved.',
      {
        type: text(TYPE),
        region: regionOf('Region of the history.'),
        metric: choice(['price', 'score'], 'price reads the Spot price of each Availability Zone, score reads the placement score of the region.'),
        days: { type: 'integer', enum: [1, 7, 30, 90], description: 'Length of the period in days. Use 7 unless the user names a period.' },
      },
      ['type', 'region', 'metric', 'days'],
    ),
    tool(
      'find_gpu_for_model',
      'For one open-weight model of the model catalog, estimate the GPU memory it needs and list the GPU instance types that can hold it, with their Spot status. ' +
        'Call this when the user asks which GPU or instance type can run a model. If the name matches several models the result lists them instead of types: ' +
        'call again with the exact repository ID.',
      {
        model: text('Repository ID of the model, for example Qwen/Qwen2.5-7B-Instruct, or a part of it.'),
        variant: text('ID of a quantization as list_models returns it. Leave out for the original model files, without quantization.'),
        context: whole('Context length in tokens, a whole number from 256 to 1048576. Default 8192.'),
        concurrency: whole('Number of requests served at the same time, a whole number from 1 to 64. Default 1.'),
        regions: regionList('Regions to read prices in. Leave out to read all four.'),
        onlyFit: { type: 'boolean', description: 'true lists only types the model fits on and is the default; false also lists types that are too small.' },
        limit: whole(ROWS),
      },
      ['model'],
    ),
    tool(
      'list_models',
      'List the models of the model catalog with their repository ID, parameter count and quantization IDs. Call this when the user asks which models are known, ' +
        'or to find the repository ID or the quantization ID that find_gpu_for_model takes.',
      { query: text('Part of a repository ID to look for, up to 40 characters. Leave out to list every model.') },
      [],
    ),
    tool(
      'get_forecast',
      'Return the stored forecast of the Spot price and the placement score of one type in one region, if there is one. This tool never runs a new forecast. ' +
        'Call it when the user asks what a price or a score is expected to do.',
      { type: text(TYPE), region: regionOf('Region of the forecast.') },
      ['type', 'region'],
    ),
  ];
}
