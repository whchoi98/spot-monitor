import type { TableStore } from '@spot-monitor/store';
import type { FastifyInstance } from 'fastify';
import type { ObjectCache } from '../data/objectCache.js';
import { loadStatus } from '../data/status.js';

/** Registered inside the /api scope. */
export function registerStatus(api: FastifyInstance, o: { cache: ObjectCache; table: TableStore; now: () => number }): void {
  api.get('/status', async (_request, reply) => {
    reply.header('cache-control', 'no-store');
    return loadStatus(o.table, o.cache.catalog(), o.now());
  });
}
