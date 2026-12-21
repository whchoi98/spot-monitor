import {
  BAND_LIMITS, CHAT, DEFAULT_FIND, FIT, FORECAST_HORIZONS, INTERRUPTION_LABELS, REGIONS, TOOL_NAMES,
  applyScore, buildCandidates, buildFitRows, hasScores, memoryNeed, reduceSeries, sortCandidates, sortFitRows, summariesOf, survivalText,
  type ChatRef, type FindFilters, type ForecastAccuracy, type ForecastSummary, type InstanceCatalog, type InstanceSpec, type ModelEntry, type ModelVariant, type RegionSnapshot, type RegionSummary,
  type SeriesEntry, type SeriesForecast, type SeriesPoint, type ToolName, type TypeStatus,
} from '@spot-monitor/shared';
import type { ToolData } from './toolData.js';
import { TOOL_INPUT, type ToolInput } from './toolDefs.js';

// The seven tools of the chat. A tool reads what the screens read (the snapshots, the catalogs,
// the series route) through the same shared functions, so a number in an answer is the number on
// the screen. What a tool returns is the only data the model has: a value that is missing comes
// with its reason and never as 0, and every result says when its data was collected.

/** What running one tool gave. */
export interface ToolOutcome {
  /** what the model reads: JSON of at most CHAT.maxResultChars characters */
  content: string;
  /** true when the tool could not answer; the content then says why */
  isError: boolean;
  /** the places on the screen that show what the result holds */
  refs: ChatRef[];
  /** the oldest collection time the result read, epoch seconds; null when it read none */
  dataAt: number | null;
}

type Json = Record<string, unknown>;

const GIB = 2 ** 30;
const DAY_SEC = 86_400;
const CODES = REGIONS.map((r) => r.code);
/** AZ prices of one region, history lines of one type, points of one line */
const MAX_AZS = 6;
const MAX_POINTS = 16;
/** The IDs the model is given: a repository name and a version id as this app's configuration writes them. Anything else stays out. */
const MODEL_ID = /^[\w.-]{1,96}(\/[\w.-]{1,96})?$/;
const VARIANT_ID = /^[\w.-]{1,80}$/;

const STATUS_UNITS =
  'spot and onDemand are USD per hour; spot is the price of one Availability Zone (az), the cheapest of the region. ' +
  'interruption, score and survival24hEstimate are for the whole region, not for an AZ. ' +
  'survival24hEstimate is an estimate of running 24 hours without an interruption. advisorAt is when the interruption frequency was collected. ' +
  'A value that is null was not collected: its reason is in the field next to it.';
const CHANGE_UNITS = ' change1dPct and change7dPct compare the cheapest price with the one 24 hours and 7 days earlier; null when no earlier price is collected. azPrices lists the cheapest Availability Zones.';
const COMPARE_UNITS = ' Without a region each type is read in the region where its Spot price is lowest.';
const GPU_UNITS =
  'need is an estimate of GPU memory: model files, 10% overhead and the KV cache; when structureRead is false the KV cache is taken as a fifth of the model files. ' +
  'verdict ok means the need stays within 90% of the GPU memory, tight means only the model files fit, no means the model files do not fit. ' +
  'spot is USD per hour in the cheapest Availability Zone (az) of the cheapest region; score and interruption are for that whole region.';
const HISTORY_UNITS = {
  price:
    'Values are the Spot price in USD per hour of one Availability Zone (az). first is the value in effect when the period began and last the newest one; ' +
    'avg is weighted by time; changePct is last against first. points is the cheapest AZ, thinned, as [time, value]. ' +
    'lastPointAt is the time of the newest point of the series: no value after that time has been collected.',
  score:
    'Values are the placement score of the whole region, 1 to 10; az holds the region code. first is the value in effect when the period began and last the newest one; ' +
    'avg is weighted by time; changePct is last against first. points is the series, thinned, as [time, value]. ' +
    'lastPointAt is the time of the newest point of the series: no value after that time has been collected.',
} as const;

const FAILURES = {
  'unknown-tool': 'There is no tool with this name.',
  'tool-failed': 'The tool could not read the data. Tell the user this could not be looked up right now; do not answer from memory.',
  'catalog-not-ready': 'The instance catalog is not loaded yet. Tell the user the data is not available right now; do not answer from memory.',
  'models-not-ready': 'The model catalog is not collected yet. Tell the user the model data is not available right now; do not answer from memory.',
  'model-not-in-catalog': 'No model of the catalog has this name. Call list_models to see the model IDs, or tell the user the model is not in the catalog.',
  'history-rate-limited': 'Too many histories were read in the last minute. Answer without the history and say that it can be asked again in a minute.',
  'history-not-found': 'No history is kept for this type and region.',
  'history-unavailable': 'The history could not be read right now. Answer without it and say so.',
  'forecast-unavailable': 'The forecast could not be read right now. Answer without it and say so.',
  'result-too-large': 'The result is too large to return. Ask for less, or answer without it and say so.',
} as const;

function failure(error: string, message: string, extra: Json = {}): ToolOutcome {
  return { content: JSON.stringify({ error, message, ...extra }), isError: true, refs: [], dataAt: null };
}
const failed = (error: keyof typeof FAILURES): ToolOutcome => failure(error, FAILURES[error]);
const noType = (type: string): ToolOutcome => failure('type-not-in-catalog', `The catalog has no instance type named ${type}. Check the name with the user, or call search_instances to find types.`);

/**
 * The result as the model reads it. A result over the limit loses rows of its list from the end
 * and says so with `truncated`; `kept` is how many rows are left, so a reference can name exactly
 * those. Null when it does not fit even without rows.
 */
function pack(result: Json, listKey: string | null): { content: string; kept: number } | null {
  const list = listKey && Array.isArray(result[listKey]) ? [...(result[listKey] as unknown[])] : null;
  let content = JSON.stringify(result);
  if (content.length <= CHAT.maxResultChars) return { content, kept: list?.length ?? 0 };
  if (!listKey || !list) return null;
  const cut: Json = { ...result, truncated: true };
  while (list.length > 0) {
    list.pop();
    cut[listKey] = list;
    content = JSON.stringify(cut);
    if (content.length <= CHAT.maxResultChars) return { content, kept: list.length };
  }
  return null;
}

function answer(result: Json, listKey: string | null, refs: (kept: number) => ChatRef[], dataAt: number | null): ToolOutcome {
  const packed = pack(result, listKey);
  if (!packed) return failed('result-too-large');
  return { content: packed.content, isError: false, refs: refs(packed.kept), dataAt };
}

/** UTC time without milliseconds, as the answer quotes it; null for a time that is missing or not a date. */
function iso(sec: number | null | undefined): string | null {
  if (sec == null || !Number.isFinite(sec) || Math.abs(sec) > 8.64e12) return null;
  return new Date(sec * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
}
const rounded = (value: number, digits: number): number => Number(value.toFixed(digits)) + 0;
const finite = (value: number | null | undefined): value is number => value != null && Number.isFinite(value);
const shortOf = (code: string): string | null => REGIONS.find((r) => r.code === code)?.short ?? null;
/** the codes that were asked for, in the order of REGIONS; all of them when none was */
const codesOf = (asked: readonly string[] | undefined): string[] => (asked ? CODES.filter((code) => asked.includes(code)) : CODES);
const specOf = (catalog: InstanceCatalog, type: string): InstanceSpec | undefined => (Object.hasOwn(catalog.specs, type) ? catalog.specs[type] : undefined);

// a snapshot is replaced as a whole on every refresh, so the index lives as long as the object
const typeIndex = new WeakMap<RegionSnapshot, Map<string, TypeStatus>>();
function typesOf(snapshot: RegionSnapshot): Map<string, TypeStatus> {
  let map = typeIndex.get(snapshot);
  if (!map) {
    map = new Map(snapshot.types.map((t) => [t.type, t]));
    typeIndex.set(snapshot, map);
  }
  return map;
}

interface Read {
  snapshots: Record<string, RegionSnapshot | undefined>;
  /** code -> the collection times of its snapshot, or the reason there is none */
  collected: Json;
  /** the oldest snapshot among those read */
  dataAt: number | null;
}

function readSnapshots(data: ToolData, codes: readonly string[]): Read {
  const read: Read = { snapshots: {}, collected: {}, dataAt: null };
  for (const code of codes) {
    const snapshot = data.snapshot(code);
    if (!snapshot) {
      read.collected[code] = { reason: 'snapshot-missing' };
      continue;
    }
    read.snapshots[code] = snapshot;
    read.collected[code] = { pricesAt: iso(snapshot.pricesAt), scoresAt: iso(snapshot.scoresAt), advisorAt: iso(snapshot.advisorAt) };
    if (read.dataAt === null || snapshot.builtAt < read.dataAt) read.dataAt = snapshot.builtAt;
  }
  return read;
}

/**
 * What the model is told when a region it asked about has no snapshot: which regions, and that a
 * list without them says nothing about their types. Undefined when every asked region was collected.
 */
function uncollectedNote(read: Read, codes: readonly string[]): string | undefined {
  const missing = codes.filter((code) => read.snapshots[code] === undefined);
  if (missing.length === 0) return undefined;
  return missing.length === codes.length
    ? `The status of ${missing.join(', ')} is not collected yet, so no instance type could be listed: this does not mean that no type matches. Tell the user the instance data is not available right now.`
    : `The status of ${missing.join(', ')} is not collected yet: the result covers the other regions only. Say so in the answer.`;
}
/** True when none of the asked regions has a snapshot: a count of matches would be a 0 that nobody counted. */
const noneCollected = (read: Read, codes: readonly string[]): boolean => codes.every((code) => read.snapshots[code] === undefined);
/** The notes of a result as one field, or no field. */
function noteField(...parts: Array<string | undefined>): { note?: string } {
  const said = parts.filter((part): part is string => part !== undefined);
  return said.length > 0 ? { note: said.join(' ') } : {};
}

const gib = (miB: number): number => rounded(miB / 1024, 2);
const gpuLabel = (spec: InstanceSpec): string | null => (spec.gpu ? `${spec.gpu.count}x ${spec.gpu.name}, ${rounded(spec.gpu.memMiBTotal / 1024, 1)} GiB in all` : null);
const specFields = (spec: InstanceSpec): Json => ({ vcpu: spec.vcpu, memGiB: gib(spec.memMiB), arch: spec.arch, gpu: gpuLabel(spec) });
const bandLabel = (band: number | null): string | null => (band == null ? null : (INTERRUPTION_LABELS[band] ?? null));

function survivalLabel(band: number | null): string | null {
  const text = survivalText(band, 24);
  if (!text) return null;
  if (text.kind === 'atLeast') return `${text.a}% or more`;
  if (text.kind === 'atMost') return `${text.a}% or less`;
  return `${text.a}% to ${text.b}%`;
}

/** Why a type has no placement score in a region. */
function scoreReason(summary: RegionSummary): string {
  if (summary.scoreState === 'pending') return 'collection-pending';
  if (summary.scoreState === 'skipped') return summary.scoreReason ?? 'skipped';
  return summary.scoreState === 'active' ? 'not-collected-yet' : 'not-requested';
}

/** The status of one type in one region. Every value that is missing has its reason next to it. */
function statusFields(od: number | null | undefined, summary: RegionSummary): Json {
  const out: Json = { spot: summary.minSpot };
  if (summary.minSpot == null) out['spotReason'] = 'no-price';
  out['az'] = summary.minAz;
  const onDemand = finite(od) && od > 0 ? od : null;
  out['onDemand'] = onDemand;
  if (onDemand == null) out['onDemandReason'] = 'not-collected';
  out['savingsPct'] = summary.savingsPct;
  const interruption = bandLabel(summary.interruption);
  out['interruption'] = interruption;
  if (interruption == null) out['interruptionReason'] = 'not-published';
  out['score'] = summary.score;
  if (summary.score == null) out['scoreReason'] = scoreReason(summary);
  out['survival24hEstimate'] = survivalLabel(interruption == null ? null : summary.interruption);
  return out;
}

function searchInstances(input: ToolInput<'search_instances'>, data: ToolData): ToolOutcome {
  const catalog = data.catalog();
  if (!catalog) return failed('catalog-not-ready');
  const codes = codesOf(input.regions);
  const read = readSnapshots(data, codes);
  const mode = input.gpuModel !== undefined || input.gpuMemGiBMin !== undefined ? 'gpu' : (input.mode ?? 'general');
  const filters: FindFilters = {
    ...DEFAULT_FIND,
    mode,
    vcpu: [input.vcpuMin ?? null, input.vcpuMax ?? null],
    memGiB: [input.memGiBMin ?? null, input.memGiBMax ?? null],
    gpuMemGiB: mode === 'gpu' ? (input.gpuMemGiBMin ?? null) : null,
    arch: input.arch ?? 'any',
    regions: codes.length === CODES.length ? [] : codes.flatMap((code) => shortOf(code) ?? []),
    maxBand: input.maxInterruption === undefined ? null : BAND_LIMITS.indexOf(input.maxInterruption),
    sort: input.sort ?? 'price',
  };

  let list = buildCandidates(catalog, read.snapshots, filters);
  const { family, maxPrice } = input;
  const gpuName = input.gpuModel?.toLowerCase();
  if (family !== undefined) list = list.filter((c) => c.spec.family === family);
  if (gpuName !== undefined) list = list.filter((c) => c.spec.gpu?.name.toLowerCase().includes(gpuName) === true);
  if (maxPrice !== undefined) list = list.filter((c) => c.price <= maxPrice);
  // as on the finder: a minimum score is applied only where a candidate has a score to compare
  let note: string | undefined;
  if (input.minScore !== undefined) {
    if (hasScores(list)) {
      list = applyScore(list, input.minScore);
      filters.minScore = input.minScore;
    } else note = 'The minimum placement score was not applied: no score is collected for these types yet. Say so in the answer.';
  }

  const shown = sortCandidates(list, filters.sort).slice(0, input.limit);
  const rows = shown.map((c): Json => {
    const snapshot = read.snapshots[c.region.code];
    const od = snapshot ? typesOf(snapshot).get(c.spec.type)?.od : null;
    return { type: c.spec.type, region: c.region.code, vcpu: c.spec.vcpu, memGiB: gib(c.spec.memMiB), ...(mode === 'gpu' ? { gpu: gpuLabel(c.spec) } : {}), ...statusFields(od, c.summary) };
  });
  const result: Json = { total: noneCollected(read, codes) ? null : list.length, ...noteField(note, uncollectedNote(read, codes)), rows, collected: read.collected, units: STATUS_UNITS };
  // the reference selects the rows the result holds; the conditions the finder does not have (family, GPU name, price) stay out of it
  return answer(result, 'rows', (kept) => (kept > 0 ? [{ kind: 'find', filters: { ...filters, sel: shown.slice(0, kept).map((c) => c.key) } }] : []), read.dataAt);
}

/** One type in one region of a snapshot: its status, or why there is none. */
function regionStatus(read: Read, code: string, type: string, detail: boolean): Json {
  const snapshot = read.snapshots[code];
  if (!snapshot) return { region: code, reason: 'snapshot-missing' };
  const status = typesOf(snapshot).get(type);
  const summary = summariesOf(snapshot).get(type);
  if (!status || !summary) return { region: code, reason: 'not-offered' };
  const out: Json = { region: code, ...statusFields(status.od, summary) };
  if (!detail) return out;
  out['change1dPct'] = summary.change1dPct;
  out['change7dPct'] = summary.change7dPct;
  out['azPrices'] = status.azs
    .flatMap((az) => (finite(az.spot) ? [{ az: az.az, spot: az.spot }] : []))
    .sort((a, b) => a.spot - b.spot)
    .slice(0, MAX_AZS);
  return out;
}

function getInstance(input: ToolInput<'get_instance'>, data: ToolData): ToolOutcome {
  const catalog = data.catalog();
  if (!catalog) return failed('catalog-not-ready');
  const spec = specOf(catalog, input.type);
  if (!spec) return noType(input.type);
  const codes = codesOf(input.regions);
  const read = readSnapshots(data, codes);
  const result: Json = {
    type: spec.type,
    spec: specFields(spec),
    regions: codes.map((code) => regionStatus(read, code, spec.type, true)),
    collected: read.collected,
    units: STATUS_UNITS + CHANGE_UNITS,
  };
  const only = codes.length === 1 ? codes[0] : undefined;
  return answer(result, 'regions', () => [{ kind: 'type', type: spec.type, region: only === undefined ? null : shortOf(only) }], read.dataAt);
}

function compareInstances(input: ToolInput<'compare_instances'>, data: ToolData): ToolOutcome {
  const catalog = data.catalog();
  if (!catalog) return failed('catalog-not-ready');
  const known = input.types.filter((type) => specOf(catalog, type));
  if (known.length === 0) return noType(input.types.join(', '));
  const codes = input.region === undefined ? CODES : [input.region];
  const read = readSnapshots(data, codes);
  const anySnapshot = codes.some((code) => read.snapshots[code]);
  const refs: ChatRef[] = [];

  const types = input.types.map((type): Json => {
    const spec = specOf(catalog, type);
    if (!spec) return { type, reason: 'type-not-in-catalog' };
    // the asked region, or the one where the type is cheapest; a region with a price before one without
    let best: { code: string; price: number | null } | null = null;
    for (const code of codes) {
      const snapshot = read.snapshots[code];
      const summary = snapshot ? summariesOf(snapshot).get(type) : undefined;
      if (!summary) continue;
      const price = finite(summary.minSpot) ? summary.minSpot : null;
      if (!best || (price != null && (best.price == null || price < best.price))) best = { code, price };
    }
    const code = best?.code ?? input.region ?? null;
    refs.push({ kind: 'type', type, region: code === null ? null : shortOf(code) });
    const status: Json = best ? regionStatus(read, best.code, type, false) : { region: code, reason: anySnapshot ? 'not-offered' : 'snapshot-missing' };
    return { type, spec: specFields(spec), status };
  });

  const result: Json = { region: input.region ?? null, types, collected: read.collected, units: STATUS_UNITS + (input.region === undefined ? COMPARE_UNITS : '') };
  return answer(result, 'types', () => refs, read.dataAt);
}

interface Line {
  az: string;
  /** ascending; the first point is at the start of the period when it lay before it */
  points: SeriesPoint[];
  /** when the newest point was collected: its own time, also when it lies before the period */
  newest: number;
  summary: Json;
  last: number;
}

/** One series as numbers the model can quote. Null when it has no point up to `now`. */
function lineOf(entry: SeriesEntry, start: number, now: number, digits: number): Line | null {
  const points: SeriesPoint[] = [];
  let newest = Number.NEGATIVE_INFINITY;
  for (const [time, value] of entry.points) {
    if (!Number.isFinite(time) || !Number.isFinite(value) || time > now) continue;
    newest = Math.max(newest, time);
    // a point before the period is the value in effect when it began
    const at = Math.max(time, start);
    const previous = points[points.length - 1];
    if (previous && previous[0] >= at) points[points.length - 1] = [previous[0], value];
    else points.push([at, value]);
  }
  const head = points[0];
  const tail = points[points.length - 1];
  if (!head || !tail) return null;
  let min = head[1];
  let max = head[1];
  let weighted = 0;
  points.forEach(([time, value], i) => {
    min = Math.min(min, value);
    max = Math.max(max, value);
    weighted += value * ((points[i + 1]?.[0] ?? now) - time);
  });
  const span = now - head[0];
  const first = head[1];
  const last = tail[1];
  return {
    az: entry.az,
    points,
    newest,
    last,
    summary: {
      az: entry.az,
      first,
      last,
      min,
      max,
      avg: rounded(span > 0 ? weighted / span : last, digits),
      // never 0 for a change that cannot be computed
      changePct: first > 0 ? rounded((last / first - 1) * 100, 1) : null,
    },
  };
}

async function getHistory(input: ToolInput<'get_history'>, data: ToolData, address: string): Promise<ToolOutcome> {
  const catalog = data.catalog();
  if (!catalog) return failed('catalog-not-ready');
  if (!specOf(catalog, input.type)) return noType(input.type);
  const { type, region, metric, days } = input;
  const got = await data.series({ type, region, metric, days }, address);
  if ('error' in got) return failed(`history-${got.error}`);

  const now = data.now();
  const lines = got.series
    .flatMap((entry) => lineOf(entry, now - days * DAY_SEC, now, metric === 'price' ? 6 : 2) ?? [])
    .sort((a, b) => a.last - b.last)
    .slice(0, MAX_AZS);
  const cheapest = lines[0];
  // The rules ask every answer for a collection time. Without one in the result the model gave the
  // current time (measured on 2026-12-21), so the result says when its newest point was collected.
  const newest = lines.reduce<number | null>((latest, line) => (latest === null || line.newest > latest ? line.newest : latest), null);
  const result: Json = { type, region, metric, days, lastPointAt: iso(newest) };
  if (newest === null) result['lastPointAtReason'] = 'no-history';
  result['series'] = lines.map((line) => line.summary);
  if (cheapest) result['points'] = { az: cheapest.az, values: reduceSeries(cheapest.points, MAX_POINTS).map(([time, value]) => [iso(time), value]) };
  else result['reason'] = 'no-history';
  result['units'] = HISTORY_UNITS[metric];
  // the series is written by the same collection that builds the snapshot of the region
  return answer(result, 'series', () => [{ kind: 'type', type, region: shortOf(region) }], data.snapshot(region)?.builtAt ?? null);
}

const plain = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]/g, '');

/** The models a name stands for: the one with that ID, else those whose ID holds it, else those that hold it once punctuation is left out. */
function matchModels(models: ModelEntry[], name: string): ModelEntry[] {
  const wanted = name.trim().toLowerCase();
  const exact = models.find((m) => m.id.toLowerCase() === wanted);
  if (exact) return [exact];
  const part = models.filter((m) => m.id.toLowerCase().includes(wanted));
  if (part.length > 0) return part;
  const letters = plain(wanted);
  return letters === '' ? [] : models.filter((m) => plain(m.id).includes(letters));
}

const variantIds = (model: ModelEntry): string[] => model.variants.flatMap((v) => (VARIANT_ID.test(v.id) ? v.id : []));

function findGpuForModel(input: ToolInput<'find_gpu_for_model'>, data: ToolData): ToolOutcome {
  const models = data.models();
  if (!models) return failed('models-not-ready');
  const found = matchModels(models.models.filter((m) => MODEL_ID.test(m.id)), input.model);
  if (found.length === 0) return failed('model-not-in-catalog');
  const model = found[0];
  if (!model || found.length > 1) {
    const matches = found.slice(0, CHAT.maxRows).map((m) => m.id);
    const result: Json = { total: found.length, matches, note: 'Several models have this name. Ask the user which one is meant, or call again with one of these IDs.' };
    if (found.length > matches.length) result['truncated'] = true;
    return answer(result, 'matches', () => [], models.builtAt);
  }

  const asked = input.variant?.toLowerCase();
  const usable = model.variants.filter((v) => VARIANT_ID.test(v.id));
  const variant: ModelVariant | undefined = asked === undefined ? (usable.find((v) => v.id === 'orig') ?? usable[0]) : usable.find((v) => v.id.toLowerCase() === asked);
  if (!variant) return failure('variant-not-in-catalog', 'This model has no version with that id. Use one of the ids in variants.', { variants: variantIds(model).slice(0, CHAT.maxRows) });
  const catalog = data.catalog();
  if (!catalog) return failed('catalog-not-ready');

  const context = input.context ?? FIT.defaultContext;
  const concurrency = input.concurrency ?? FIT.defaultConcurrency;
  const need = memoryNeed({ bytes: variant.bytes, arch: model.arch, context, concurrency });
  const codes = codesOf(input.regions);
  const read = readSnapshots(data, codes);
  const fitting = sortFitRows(buildFitRows(catalog, read.snapshots, need, codes), 'fit').filter((row) => !input.onlyFit || (row.fit != null && row.fit.verdict !== 'no'));

  const rows = fitting.slice(0, input.limit).map((row): Json => {
    const summary = row.minRegion == null ? null : (row.regions[row.minRegion] ?? null);
    const out: Json = { type: row.spec.type, gpu: gpuLabel(row.spec), verdict: row.fit?.verdict ?? null };
    if (!row.fit) out['verdictReason'] = 'gpu-memory-not-published';
    out['headroomPct'] = row.fit ? Math.round(row.fit.headroom * 100) + 0 : null;
    out['gpusNeeded'] = row.fit?.gpus ?? null;
    out['spot'] = row.minPrice;
    if (row.minPrice == null) out['spotReason'] = 'no-price';
    out['region'] = row.minRegion;
    out['az'] = summary?.minAz ?? null;
    out['score'] = summary?.score ?? null;
    if (summary && summary.score == null) out['scoreReason'] = scoreReason(summary);
    out['interruption'] = summary ? bandLabel(summary.interruption) : null;
    if (summary && summary.interruption == null) out['interruptionReason'] = 'not-published';
    return out;
  });

  const gibOf = (bytes: number): number => rounded(bytes / GIB, 2);
  const longest = model.arch?.maxContext ?? null;
  const result: Json = {
    model: model.id,
    variant: variant.id,
    context,
    concurrency,
    need: { totalGiB: gibOf(need.totalBytes), modelFilesGiB: gibOf(need.fileBytes), overheadGiB: gibOf(need.overheadBytes), kvCacheGiB: gibOf(need.kvBytes), estimate: true },
    structureRead: model.arch != null,
    gated: model.gated,
    modelCollectedAt: iso(model.fetchedAt),
    ...noteField(longest != null && context > longest ? `The context is longer than the ${longest} tokens the model's own configuration names.` : undefined, uncollectedNote(read, codes)),
    total: noneCollected(read, codes) ? null : fitting.length,
    rows,
    collected: read.collected,
    units: GPU_UNITS,
  };
  const only = codes.length === 1 ? codes[0] : undefined;
  const region = (only === undefined ? null : shortOf(only)) ?? 'all';
  return answer(result, 'rows', () => [{ kind: 'gpu', model: model.id, variant: variant.id, context, concurrency, region }], read.dataAt);
}

function listModels(input: ToolInput<'list_models'>, data: ToolData): ToolOutcome {
  const models = data.models();
  if (!models) return failed('models-not-ready');
  const query = input.query?.toLowerCase();
  const found = models.models.filter((m) => MODEL_ID.test(m.id) && (query === undefined || m.id.toLowerCase().includes(query)));
  // the ID, the size and the version ids only: names and labels are text this app did not write
  const shown = found.slice(0, CHAT.maxRows).map((m): Json => ({ id: m.id, paramsBillion: finite(m.params) ? rounded(m.params / 1e9, 2) : null, gated: m.gated, variants: variantIds(m) }));
  const result: Json = { total: found.length, models: shown, modelsCollectedAt: iso(models.builtAt) };
  if (found.length > shown.length) result['truncated'] = true;
  return answer(result, 'models', () => [], models.builtAt);
}

const FORECAST_UNITS =
  'Every value is an estimate. price is the Spot price in USD per hour by Availability Zone (az), the AZ with the lowest p50 in 24 hours first; lowestAz names it. ' +
  'atForecastTime is the value when the forecast was made (madeAt) and avg7d the average of the 7 days before it. ' +
  'p10, p50 and p90 are the estimated range and its middle at the time at; direction compares p50 with atForecastTime. ' +
  'score is the placement score of the whole region, 1 to 10, in the same form. historyDays is how many days of history the forecast read: under 14 it is for reference only. ' +
  'accuracy is how earlier forecasts did: errorPct is the mean error of p50 in percent of the actual value, rangeHitPct the share of actual values inside p10 to p90 (80 is expected); ' +
  'scope own means the samples are of this series, group of all series of its kind. ' +
  'explanation is the stored reading of the price forecast: the AZ it recommends by price and its confidence. A part that is null has no forecast: scoreMissing and noForecast say why.';
// A stored name or reason goes to the model only when it is one this app writes: an AZ name, the name the serving server gives its model, a word of a fixed list.
const AZ_NAME = /^[a-z0-9-]{4,32}$/;
const FORECAST_MODEL = /^[\w.@-]{1,64}$/;
const SKIP_REASONS: readonly string[] = ['short', 'value', 'engine'];
const SCORE_MISSING: readonly string[] = ['no-config', ...SKIP_REASONS];
const CONFIDENCES: readonly string[] = ['high', 'medium', 'low'];
const DIRECTIONS: readonly string[] = ['up', 'flat', 'down'];
const HORIZON_NAMES: readonly string[] = FORECAST_HORIZONS;
const PRICE_DIGITS = 4;
const SCORE_DIGITS = 1;

/** One series of a forecast: the value at the forecast time and the range at each horizon. The path of the chart is left out. Throws for a series that is not one. */
function seriesJson(series: SeriesForecast, digits: number): Json {
  if (!finite(series.last)) throw new Error('the series has no value at the forecast time');
  const horizons = series.horizons.map((h): Json => {
    if (!HORIZON_NAMES.includes(h.horizon) || !finite(h.low) || !finite(h.mid) || !finite(h.high)) throw new Error('a horizon of the series cannot be read');
    return { horizon: h.horizon, at: iso(h.targetAt), p10: rounded(h.low, digits), p50: rounded(h.mid, digits), p90: rounded(h.high, digits), direction: DIRECTIONS.includes(h.direction) ? h.direction : null };
  });
  return { atForecastTime: rounded(series.last, digits), avg7d: finite(series.avg7) ? rounded(series.avg7, digits) : null, historyDays: finite(series.historyDays) ? series.historyDays : null, horizons };
}

const accuracyJson = (rows: readonly ForecastAccuracy[]): Json[] =>
  rows
    .filter((row) => HORIZON_NAMES.includes(row.horizon) && finite(row.n) && finite(row.mape) && finite(row.hitRate))
    .slice(0, HORIZON_NAMES.length)
    .map((row): Json => ({ horizon: row.horizon, scope: row.scope === 'own' ? 'own' : 'group', samples: row.n, errorPct: rounded(row.mape, 1), rangeHitPct: rounded(row.hitRate * 100, 0) }));

/**
 * A stored forecast as the model reads it: the numbers of the summary, when it was made and that
 * every value is an estimate. Of the explanation only the AZ and the confidence: its sentences
 * were written by another model. Throws for a value that is not a forecast.
 */
function forecastJson(forecast: ForecastSummary): Json {
  const madeAt = iso(forecast.generatedAt);
  if (madeAt === null) throw new Error('the forecast has no time');
  let price: Json | null = null;
  if (forecast.price) {
    const mid24 = (az: SeriesForecast): number => az.horizons.find((h) => h.horizon === '24h')?.mid ?? az.last;
    const azs = forecast.price.azs.filter((az) => AZ_NAME.test(az.az)).sort((a, b) => mid24(a) - mid24(b));
    const shown = azs.slice(0, MAX_AZS).map((az): Json => ({ az: az.az, ...seriesJson(az, PRICE_DIGITS) }));
    price = {
      lowestAz: AZ_NAME.test(forecast.price.lowestAz) ? forecast.price.lowestAz : null,
      azs: shown,
      ...(azs.length > shown.length ? { azsLeftOut: azs.length - shown.length } : {}),
      noForecast: forecast.price.skipped.filter((s) => AZ_NAME.test(s.az) && SKIP_REASONS.includes(s.reason)).slice(0, MAX_AZS).map((s): Json => ({ az: s.az, reason: s.reason })),
    };
  }
  const score: Json | null = forecast.score ? { scope: 'region', config: forecast.score.kind === 'family' ? 'family' : 'type', ...seriesJson(forecast.score, SCORE_DIGITS) } : null;
  const told = forecast.explanation;
  return {
    available: true,
    estimate: true,
    madeAt,
    model: FORECAST_MODEL.test(forecast.model) ? forecast.model : null,
    price,
    score,
    scoreMissing: forecast.scoreMissing != null && SCORE_MISSING.includes(forecast.scoreMissing) ? forecast.scoreMissing : null,
    explanation: told ? { madeAt: iso(told.madeAt), recommendedAz: AZ_NAME.test(told.recommendedAz) ? told.recommendedAz : null, confidence: CONFIDENCES.includes(told.confidence) ? told.confidence : null } : null,
    accuracy: { price: accuracyJson(forecast.accuracy.price), score: accuracyJson(forecast.accuracy.score) },
    units: FORECAST_UNITS,
  };
}

/** Reads the stored forecast. It runs no forecast and asks for no explanation: the lookup is the only thing it calls. */
async function getForecast(input: ToolInput<'get_forecast'>, data: ToolData): Promise<ToolOutcome> {
  const lookup = data.forecast;
  if (!lookup) return answer({ available: false, reason: 'not-connected' }, null, () => [], null);
  const catalog = data.catalog();
  if (!catalog) return failed('catalog-not-ready');
  if (!specOf(catalog, input.type)) return noType(input.type);
  let result: Json;
  try {
    const forecast = await lookup(input.type, input.region);
    result = forecast == null ? { available: false, reason: 'not-run' } : forecastJson(forecast);
  } catch {
    return failed('forecast-unavailable');
  }
  const region = shortOf(input.region);
  const refs: ChatRef[] = region === null ? [] : [{ kind: 'forecast', type: input.type, region }];
  return answer(result, null, () => refs, null);
}

const isToolName = (name: string): name is ToolName => (TOOL_NAMES as readonly string[]).includes(name);

/**
 * Runs one tool call of the model. The name and the input are checked before anything is read: a
 * tool that does not exist or an input outside its schema is answered with an error that names
 * the fields, so the model can correct the call. Never throws; a failure while reading is an
 * error result without the detail of the failure.
 */
export async function runTool(name: string, input: unknown, data: ToolData, ctx: { address: string }): Promise<ToolOutcome> {
  if (!isToolName(name)) return failed('unknown-tool');
  const parsed = TOOL_INPUT[name].safeParse(input);
  if (!parsed.success) {
    const issues = parsed.error.issues.slice(0, 6).map((issue) => `${issue.path.length > 0 ? issue.path.join('.') : 'input'}: ${issue.message}`);
    return failure('bad-input', `${issues.join('; ').slice(0, 600)}. Correct the input and call the tool again, or answer without it.`);
  }
  try {
    switch (name) {
      case 'search_instances':
        return searchInstances(parsed.data as ToolInput<'search_instances'>, data);
      case 'get_instance':
        return getInstance(parsed.data as ToolInput<'get_instance'>, data);
      case 'compare_instances':
        return compareInstances(parsed.data as ToolInput<'compare_instances'>, data);
      case 'get_history':
        return await getHistory(parsed.data as ToolInput<'get_history'>, data, ctx.address);
      case 'find_gpu_for_model':
        return findGpuForModel(parsed.data as ToolInput<'find_gpu_for_model'>, data);
      case 'list_models':
        return listModels(parsed.data as ToolInput<'list_models'>, data);
      case 'get_forecast':
        return await getForecast(parsed.data as ToolInput<'get_forecast'>, data);
    }
  } catch {
    return failed('tool-failed');
  }
}
