import type { ForecastUsage, StatusResponse } from '@spot-monitor/shared';
import type { TableStore } from '@spot-monitor/store';
import type { FastifyInstance } from 'fastify';
import { errorName, maskIdentifiers } from '../data/mask.js';
import type { ObjectCache } from '../data/objectCache.js';
import { Reuse } from '../data/reuse.js';
import { forecastStatus, loadStatus } from '../data/status.js';

/** The jobs run every 10 minutes at most, so half a minute of age shows nothing wrong. */
const REUSE_SEC = 30;

/**
 * Registered inside the /api scope. The answer is read from the table once in 30 seconds however
 * many browsers ask. On the public site a failed job shows the name of its error and nothing of
 * the sentence; behind the login the sentence is shown without account numbers and ARNs.
 */
export function registerStatus(
  api: FastifyInstance,
  o: { cache: ObjectCache; table: TableStore; now: () => number; open: boolean; /** the explanations of forecasts made today; the answer has no forecast part without it */ forecastUsage?: () => Promise<ForecastUsage> },
): void {
  const reuse = new Reuse<StatusResponse>({ ttlSec: REUSE_SEC, maxEntries: 1, now: o.now });
  const shown = o.open ? errorName : maskIdentifiers;
  api.get('/status', async (_request, reply) => {
    reply.header('cache-control', 'no-store');
    return reuse.get('status', async () => {
      const status = await loadStatus(o.table, o.cache.catalog(), o.now());
      const forecast = o.forecastUsage ? await forecastStatus(o.cache, o.forecastUsage) : null;
      return { ...status, jobs: status.jobs.map((job) => ({ ...job, err: job.err == null ? null : shown(job.err) })), ...(forecast ? { forecast } : {}) };
    });
  });
}
