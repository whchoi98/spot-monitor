import { buildExplainInput, runExplain } from '@spot-monitor/forecast';
import type { Explainer, Limits } from '@spot-monitor/forecast';
import { DAY_SEC, gridEnd, isRegion, priceStats } from '@spot-monitor/shared';
import type { ExplainResponse, ForecastResponse, ForecastSummary, ForecastUsage } from '@spot-monitor/shared';
import type { TableStore } from '@spot-monitor/store';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { ForecastData } from '../data/forecast.js';
import type { ObjectCache } from '../data/objectCache.js';
import { Reuse } from '../data/reuse.js';
import { RETENTION_DAYS, readSeries } from '../data/series.js';
import { VISITOR_PASS_HEADER } from '../data/visitorPass.js';
import type { VisitorPass } from '../data/visitorPass.js';
import { RateWindow, clientAddress } from '../plugins/rateLimit.js';

const Pair = z.strictObject({ type: z.string().max(64).regex(/^[a-z0-9-]+\.[a-z0-9-]+$/), region: z.string().refine(isRegion) });

/** The use of the day changes when an explanation is made: a screen sees one made by another server within a minute. */
const USAGE = { ttlSec: 60, maxEntries: 1 };
/** A request names one type and one Region. */
const BODY_LIMIT = 2048;
/** A page of another site cannot add this header to a request without the browser asking this server first. */
const OWN_HEADER = 'x-spot-monitor';

/** A request of this app's own page, as the visitor count reads it. */
function ownRequest(request: FastifyRequest): boolean {
  const site = request.headers['sec-fetch-site'];
  return request.headers[OWN_HEADER] === '1' && (site === undefined || site === 'same-origin');
}

/** The name of the AZ with the lowest price; of two equal ones the first by name. Empty when none has a price. */
function lowest<T extends { az: string }>(azs: readonly T[], price: (az: T) => number | null): string {
  let best: { az: string; price: number } | null = null;
  for (const az of azs) {
    const value = price(az);
    if (value == null) continue;
    if (!best || value < best.price || (value === best.price && az.az < best.az)) best = { az: az.az, price: value };
  }
  return best?.az ?? '';
}

/**
 * Registered inside the /api scope. GET gives the numbers the forecast job stored; it never asks
 * a model. POST is the one path that calls the model that writes the explanation: only for a
 * request of this app's own page with the pass of a visitor, for a pair that has a price
 * forecast, and inside the limits of the day, of the visitor and of the network address. The
 * visitor is the cookie of a browser, and a browser that drops it is a new visitor every time:
 * the address is what holds such a client to a part of the day. It is counted in this Pod's
 * memory only, so an address has `perAddressDay` in every Pod and starts again when a Pod
 * restarts. Neither path asks the serving server.
 */
export function registerForecast(
  api: FastifyInstance,
  o: {
    cache: ObjectCache;
    table: TableStore;
    now: () => number;
    forecast: ForecastData;
    limits: Limits;
    explainer: Explainer;
    pass: VisitorPass;
    /** an explanation younger than this is returned as it is */
    cacheSec: number;
    /** explanations made for one network address in one UTC day, in this Pod */
    perAddressDay: number;
  },
): void {
  const usage = new Reuse<ForecastUsage>({ ...USAGE, now: o.now });
  const addressDays = new RateWindow({ limit: o.perAddressDay, windowSec: DAY_SEC, now: o.now });
  /**
   * The limits with the day of one address in front of them. A place is taken before the table
   * is asked, so two requests that arrive together cannot both take the last one, and given back
   * when the table refuses or the call turns out to have used nothing. A stored explanation is
   * answered before any of this is asked: it calls no model.
   */
  const forAddress = (address: string): Limits => ({
    usage: () => o.limits.usage(),
    visitorLeft: (visitor) => o.limits.visitorLeft(visitor),
    async reserve(visitor, at = o.now()) {
      if (addressDays.hit(address) !== 0) return { ok: false, reason: 'limit-address' };
      try {
        const reserved = await o.limits.reserve(visitor, at);
        if (!reserved.ok) addressDays.release(address, at);
        return reserved;
      } catch (error) {
        addressDays.release(address, at);
        throw error;
      }
    },
    async release(visitor, at = o.now()) {
      addressDays.release(address, at);
      await o.limits.release(visitor, at);
    },
  });

  api.get('/forecast', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    const query = Pair.safeParse(request.query);
    if (!query.success) return reply.code(400).send({ error: 'bad-request' });
    const { type, region } = query.data;
    const [forecast, profile, used] = await Promise.all([
      o.forecast.readForecast(type, region),
      o.forecast.readProfile(type, region),
      usage.get('usage', () => o.limits.usage()),
    ]);
    return { forecast, usage: used, profile, explainCacheSec: o.cacheSec } satisfies ForecastResponse;
  });

  api.post('/forecast/explain', { bodyLimit: BODY_LIMIT }, async (request, reply) => {
    reply.header('cache-control', 'no-store');
    if (!ownRequest(request)) return reply.code(403).send({ error: 'cross-site' });
    const header = request.headers[VISITOR_PASS_HEADER];
    const visitor = o.pass.visitorOf(typeof header === 'string' ? header : undefined);
    if (visitor === null) return reply.code(401).send({ error: 'pass' });
    const body = Pair.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: 'bad-request' });
    const { type, region } = body.data;

    // the limit of the address goes out as limit-day with its scope: see ExplainResponse.scope
    const answer = async (forecast: ForecastSummary | null, made: boolean, refused: ExplainResponse['refused'] | 'limit-address'): Promise<ExplainResponse> => {
      const used = await o.limits.usage();
      usage.set('usage', used);
      const why: Pick<ExplainResponse, 'refused' | 'scope'> = refused === 'limit-address' ? { refused: 'limit-day', scope: 'address' } : { refused };
      return { forecast, made, ...why, usage: used, visitorLeft: await o.limits.visitorLeft(visitor) };
    };

    const summary = await o.forecast.readForecast(type, region);
    const catalog = o.cache.catalog();
    const spec = catalog && Object.hasOwn(catalog.specs, type) ? catalog.specs[type] : undefined;
    const price = summary?.price;
    // an explanation recommends an AZ by its price forecast: without one there is nothing to write
    if (!summary || !catalog || !spec || !price || price.azs.length === 0) return answer(summary, false, 'no-forecast');

    // what the type costs now: from the snapshot when it has the type, else from the forecast and the catalog
    const now = o.cache.snapshot(region)?.types.find((t) => t.type === type) ?? null;
    const outcome = await runExplain(
      { table: o.table, explainer: o.explainer, limits: forAddress(clientAddress(request)), now: o.now, cacheSec: o.cacheSec },
      {
        type,
        region,
        visitor,
        basedOn: summary.generatedAt,
        lowestNowAz: lowest(now?.azs ?? [], (az) => az.spot) || lowest(price.azs, (az) => az.last),
        input: async () => {
          const asOf = gridEnd(o.now());
          const series = await readSeries(o.table, catalog, { kind: 'price', region, type, days: RETENTION_DAYS }, o.now());
          return buildExplainInput({
            summary,
            spec,
            onDemand: now?.od ?? catalog.regions[region]?.onDemand[type] ?? null,
            interruption: now?.interruption ?? null,
            stats: Object.fromEntries(series.map((s) => [s.az, priceStats(s.points, asOf)])),
          });
        },
      },
    );
    if (outcome.refused === 'failed') request.log.warn({ region, type, failure: outcome.failure }, 'explanation failed');
    if (outcome.explanation) o.forecast.noteExplanation(type, region, outcome.explanation);
    return answer({ ...summary, explanation: outcome.explanation }, outcome.made, outcome.refused);
  });
}
