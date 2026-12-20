import { isRegion } from '@spot-monitor/shared';
import { snapshotKey } from '@spot-monitor/store';
import type { FastifyInstance } from 'fastify';
import type { ObjectCache } from '../data/objectCache.js';
import { sendCached } from './cached.js';

/** Registered inside the /api scope. */
export function registerSnapshot(api: FastifyInstance, o: { cache: ObjectCache; now: () => number }): void {
  api.get<{ Params: { region: string } }>('/snapshot/:region', async (request, reply) => {
    const { region } = request.params;
    if (!isRegion(region)) return reply.code(404).send({ error: 'unknown-region' });
    const cached = o.cache.get(snapshotKey(region));
    if (!cached) return reply.code(503).send({ error: 'snapshot-not-ready' });
    return sendCached(request, reply, cached, o.now());
  });
}
