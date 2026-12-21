import { scoreConfigIdFor } from '@spot-monitor/shared';
import type { ForecastSummary, InstanceCatalog, ModelCatalog, RegionSnapshot, SeriesResponse } from '@spot-monitor/shared';
import type { ObjectCache } from '../data/objectCache.js';

// What the tools of the chat read. The tools get this interface and nothing else: no table, no
// object store and no request, so a tool cannot read more than a screen of the app can.

/**
 * The stored forecast of one type in one region as the forecast screen reads it, or null when the
 * forecast job has made none. A lookup only reads: it runs no forecast and asks for no explanation.
 */
export type ForecastLookup = (type: string, region: string) => Promise<ForecastSummary | null>;

export interface HistoryQuery {
  type: string;
  /** region code */
  region: string;
  metric: 'price' | 'score';
  days: number;
}

/** Why a history could not be read: the limit of the series route, a subject it does not have, or anything else. */
export interface HistoryFailure {
  error: 'rate-limited' | 'not-found' | 'unavailable';
}

export interface ToolData {
  catalog(): InstanceCatalog | null;
  /** the parsed snapshot of a region code; null while it has not arrived */
  snapshot(code: string): RegionSnapshot | null;
  models(): ModelCatalog | null;
  /** The history of a type, read as the visitor at `address` would read it from the chart. Never throws. */
  series(q: HistoryQuery, address: string): Promise<SeriesResponse | HistoryFailure>;
  forecast?: ForecastLookup;
  /** epoch seconds */
  now(): number;
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isPoint = (value: unknown): boolean => Array.isArray(value) && value.length === 2 && typeof value[0] === 'number' && typeof value[1] === 'number';

function isSeriesResponse(value: unknown, kind: 'price' | 'score'): value is SeriesResponse {
  return (
    isObject(value) &&
    value['kind'] === kind &&
    Array.isArray(value['series']) &&
    value['series'].every((entry) => isObject(entry) && typeof entry['az'] === 'string' && Array.isArray(entry['points']) && entry['points'].every(isPoint))
  );
}

/** An IPv4 or IPv6 address as a proxy writes it: the only thing this module puts into a header. */
const ADDRESS = /^[0-9a-fA-F:.]{2,45}$/;

/**
 * The data of the tools, from the object cache and from the app's own series route. A history is
 * asked from `GET /api/series` inside the process instead of from the table: the reuse of that
 * route and its read limits (per Pod and per address) then hold for the chat as they do for the
 * charts, and the visitor's address is the one that is counted.
 */
export function toolData(o: {
  cache: ObjectCache;
  /** a request to this app without the network, as `app.inject` makes it */
  inject: (url: string, headers: Record<string, string>) => Promise<{ statusCode: number; body: string }>;
  forecast?: ForecastLookup;
  now(): number;
}): ToolData {
  async function series(q: HistoryQuery, address: string): Promise<SeriesResponse | HistoryFailure> {
    try {
      const catalog = o.cache.catalog();
      if (!catalog || !ADDRESS.test(address)) return { error: 'unavailable' };
      const spec = Object.hasOwn(catalog.specs, q.type) ? catalog.specs[q.type] : undefined;
      if (!spec) return { error: 'not-found' };
      const query = new URLSearchParams({ kind: q.metric, region: q.region });
      if (q.metric === 'price') query.set('type', q.type);
      else query.set('config', scoreConfigIdFor(spec));
      query.set('days', String(q.days));
      // the route reads the viewer as the second address from the right, where CloudFront writes it
      const res = await o.inject(`/api/series?${query.toString()}`, { 'x-forwarded-for': `${address}, 127.0.0.1` });
      if (res.statusCode === 429) return { error: 'rate-limited' };
      if (res.statusCode === 404) return { error: 'not-found' };
      if (res.statusCode !== 200) return { error: 'unavailable' };
      const body: unknown = JSON.parse(res.body);
      return isSeriesResponse(body, q.metric) ? body : { error: 'unavailable' };
    } catch {
      return { error: 'unavailable' };
    }
  }

  return {
    catalog: () => o.cache.catalog(),
    snapshot: (code) => o.cache.snapshot(code),
    models: () => o.cache.models(),
    series,
    ...(o.forecast ? { forecast: o.forecast } : {}),
    now: o.now,
  };
}
