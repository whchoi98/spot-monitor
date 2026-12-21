import { isRegion } from '@spot-monitor/shared';
import type { SeriesResponse } from '@spot-monitor/shared';
import type { TableStore } from '@spot-monitor/store';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { ObjectCache } from '../data/objectCache.js';
import { Reuse } from '../data/reuse.js';
import { RETENTION_DAYS, readSeries, seriesIds, seriesSubject, windowSeries } from '../data/series.js';
import type { RawSeries } from '../data/series.js';
import { RateWindow, clientAddress } from '../plugins/rateLimit.js';

const region = z.string().refine(isRegion);
const days = z.coerce.number().int().min(1).max(RETENTION_DAYS).default(14);
const Query = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('price'), region, type: z.string().max(64).regex(/^[a-z0-9-]+\.[a-z0-9-]+$/), days }),
  z.strictObject({ kind: z.literal('score'), region, config: z.string().max(64).regex(/^[tf]:[a-z0-9.-]+$/), days }),
]);

/** A price changes every 10 minutes at most: an answer is good for 5 minutes, for everyone who asks the same. */
const REUSE = { ttlSec: 300, maxEntries: 300 };
/**
 * What one read returned, kept for the moment in which a screen asks for several ranges of the
 * same type: they are all cut from that one read.
 */
const RAW = { ttlSec: 20, maxEntries: 8 };
/**
 * Reads of the table by this Pod in one minute. One read covers 90 days of every AZ of a type (or the score series of a region), so
 * this is what bounds the cost of a public page that anyone can ask for any type.
 */
const READS = { limit: 30, windowSec: 60 };
/** Half of them at most for one address: no single address can use up what everyone else needs. */
const READS_PER_ADDRESS = { limit: 15, windowSec: 60 };

/** Registered inside the /api scope. */
export function registerSeries(api: FastifyInstance, o: { cache: ObjectCache; table: TableStore; now: () => number }): void {
  const reuse = new Reuse<SeriesResponse>({ ...REUSE, now: o.now });
  const raw = new Reuse<RawSeries[]>({ ...RAW, now: o.now });
  const reads = new RateWindow({ ...READS, now: o.now, maxKeys: 1 });
  const share = new RateWindow({ ...READS_PER_ADDRESS, now: o.now });

  api.get('/series', async (request, reply) => {
    const query = Query.safeParse(request.query);
    if (!query.success) return reply.code(400).send({ error: 'bad-request' });
    const catalog = o.cache.catalog();
    if (!catalog) return reply.code(503).send({ error: 'catalog-not-ready' });
    const q = query.data;
    const subject = seriesSubject(q);
    const key = `${subject}|${q.days}`;
    // a minute in the browser saves the request altogether
    reply.header('cache-control', 'private, max-age=60');

    const kept = reuse.peek(key) ?? reuse.pending(key);
    if (kept !== undefined) return kept;
    // nothing to read for a name the catalog does not have: it costs no read and is not kept,
    // because the names a client can make up have no end
    if (seriesIds(catalog, q).length === 0) return windowSeries([], q, o.now());

    let read = raw.peek(subject) ?? raw.pending(subject);
    if (read === undefined) {
      const address = clientAddress(request);
      // a refused read counts against nobody: the address first, then the Pod, then the address is charged
      const wait = share.full(address) ? share.hit(address) : reads.hit('series') || share.hit(address);
      if (wait > 0) {
        if (reads.firstRefusal('series')) request.log.warn('series reads of the minute are used up');
        return reply.code(429).header('retry-after', String(wait)).header('cache-control', 'no-store').send({ error: 'rate-limited' });
      }
      read = raw.load(subject, () => readSeries(o.table, catalog, q, o.now()));
    }
    const loaded = read;
    return reuse.load(key, async () => windowSeries(await loaded, q, o.now()));
  });
}
