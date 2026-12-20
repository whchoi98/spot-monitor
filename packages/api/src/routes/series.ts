import { isRegion } from '@spot-monitor/shared';
import type { TableStore } from '@spot-monitor/store';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { ObjectCache } from '../data/objectCache.js';
import { RETENTION_DAYS, loadSeries } from '../data/series.js';

const region = z.string().refine(isRegion);
const days = z.coerce.number().int().min(1).max(RETENTION_DAYS).default(14);
const Query = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('price'), region, type: z.string().max(64).regex(/^[a-z0-9-]+\.[a-z0-9-]+$/), days }),
  z.strictObject({ kind: z.literal('score'), region, config: z.string().max(64).regex(/^[tf]:[a-z0-9.-]+$/), days }),
]);

/** Registered inside the /api scope. */
export function registerSeries(api: FastifyInstance, o: { cache: ObjectCache; table: TableStore; now: () => number }): void {
  api.get('/series', async (request, reply) => {
    const query = Query.safeParse(request.query);
    if (!query.success) return reply.code(400).send({ error: 'bad-request' });
    const catalog = o.cache.catalog();
    if (!catalog) return reply.code(503).send({ error: 'catalog-not-ready' });
    // prices change every 10 minutes at most, so a minute in the browser saves repeated reads
    reply.header('cache-control', 'private, max-age=60');
    return loadSeries(o.table, catalog, query.data, o.now());
  });
}
