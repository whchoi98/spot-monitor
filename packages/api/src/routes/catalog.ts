import { INSTANCE_CATALOG_KEY, MODEL_CATALOG_KEY } from '@spot-monitor/store';
import type { FastifyInstance } from 'fastify';
import type { ObjectCache } from '../data/objectCache.js';
import { sendCached } from './cached.js';

/** Registered inside the /api scope. */
export function registerCatalog(api: FastifyInstance, o: { cache: ObjectCache; now: () => number }): void {
  api.get('/catalog/instances', async (request, reply) => {
    const cached = o.cache.get(INSTANCE_CATALOG_KEY);
    if (!cached) return reply.code(503).send({ error: 'catalog-not-ready' });
    return sendCached(request, reply, cached, o.now());
  });
  api.get('/catalog/models', async (request, reply) => {
    const cached = o.cache.get(MODEL_CATALOG_KEY);
    if (!cached) return reply.code(503).send({ error: 'models-not-ready' });
    return sendCached(request, reply, cached, o.now());
  });
}
