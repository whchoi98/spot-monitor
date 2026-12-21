import type { ChatUsage, ForecastUsage, StatusResponse } from '@spot-monitor/shared';
import type { TableStore } from '@spot-monitor/store';
import type { FastifyInstance } from 'fastify';
import { errorName, maskIdentifiers } from '../data/mask.js';
import type { ObjectCache } from '../data/objectCache.js';
import { Reuse } from '../data/reuse.js';
import { chatUsageOrNull, forecastStatusOrNull, loadStatus } from '../data/status.js';

/** The jobs run every 10 minutes at most, so half a minute of age shows nothing wrong. */
const REUSE_SEC = 30;

/**
 * Registered inside the /api scope. The answer is read from the table once in 30 seconds however
 * many browsers ask. On the public site a failed job shows the name of its error and nothing of
 * the sentence; behind the login the sentence is shown without account numbers and ARNs.
 */
export function registerStatus(
  api: FastifyInstance,
  o: {
    cache: ObjectCache;
    table: TableStore;
    now: () => number;
    open: boolean;
    /** the explanations of forecasts made today; the answer has no forecast part without it */
    forecastUsage?: () => Promise<ForecastUsage>;
    /** the questions of the chat asked today; the answer has no chat part without it */
    chatUsage?: () => Promise<ChatUsage>;
  },
): void {
  const reuse = new Reuse<StatusResponse>({ ttlSec: REUSE_SEC, maxEntries: 1, now: o.now });
  const shown = o.open ? errorName : maskIdentifiers;
  api.get('/status', async (_request, reply) => {
    reply.header('cache-control', 'no-store');
    return reuse.get('status', async () => {
      // the forecast and the chat parts are extras: a read of theirs that fails leaves that part out, never the answer
      const [status, forecast, chat] = await Promise.all([
        loadStatus(o.table, o.cache.catalog(), o.now()),
        forecastStatusOrNull(o.cache, o.forecastUsage),
        chatUsageOrNull(o.chatUsage),
      ]);
      return { ...status, jobs: status.jobs.map((job) => ({ ...job, err: job.err == null ? null : shown(job.err) })), ...(forecast ? { forecast } : {}), ...(chat ? { chat } : {}) };
    });
  });
}
