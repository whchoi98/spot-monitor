import fastifyCookie from '@fastify/cookie';
import type { ObjectStore, TableStore } from '@spot-monitor/store';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import { createAuth, createIdTokenVerifier } from './auth.js';
import type { SessionUser } from './auth.js';
import type { Config } from './config.js';
import { ObjectCache, cacheKeys } from './data/objectCache.js';
import { registerHeaders } from './plugins/headers.js';
import { registerSession, requireUser } from './plugins/session.js';
import { registerStatic } from './plugins/static.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerCatalog } from './routes/catalog.js';
import { registerHealth } from './routes/health.js';
import { registerMe } from './routes/me.js';
import { registerSeries } from './routes/series.js';
import { registerSnapshot } from './routes/snapshot.js';
import { registerStatus } from './routes/status.js';

export interface AppDeps {
  config: Config;
  objects: ObjectStore;
  table: TableStore;
  cookieKey: Buffer;
  /** epoch seconds */
  now(): number;
  verifyIdToken?: (token: string) => Promise<SessionUser>;
  fetchImpl?: typeof fetch;
  /** request log as JSON lines on stdout */
  logger?: boolean;
  /** snapshots and catalog in memory; without one the app creates its own and refreshes it every minute */
  cache?: ObjectCache;
}

// The callback address carries the authorization code, so the query of a login path is not logged.
const loggerOptions = {
  serializers: {
    req(request: { method: string; url: string }) {
      const url = request.url.startsWith('/auth/') ? (request.url.split('?')[0] ?? '') : request.url;
      return { method: request.method, url };
    },
  },
};

/**
 * Builds the HTTP app. /healthz, the login paths and the static files answer without a session;
 * every route registered in the /api scope goes through requireUser first.
 */
export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const { config } = deps;
  const app = Fastify({ logger: deps.logger ? loggerOptions : false });

  const { cognito } = config;
  const verifyIdToken =
    deps.verifyIdToken ??
    (cognito
      ? createIdTokenVerifier({ region: config.region, userPoolId: cognito.userPoolId, clientId: cognito.clientId })
      : async (): Promise<SessionUser> => {
          throw new Error('the hosted login is not configured');
        });
  const auth = createAuth({
    config,
    cookieKey: deps.cookieKey,
    verifyIdToken,
    now: () => deps.now() * 1000,
    ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
  });

  await app.register(fastifyCookie);
  registerHeaders(app);
  registerSession(app);

  app.setErrorHandler(async (error: { statusCode?: number }, request, reply) => {
    const status = typeof error.statusCode === 'number' && error.statusCode >= 400 && error.statusCode < 500 ? error.statusCode : 500;
    if (status === 500) request.log.error({ err: error }, 'request failed');
    return reply.code(status).send({ error: status === 500 ? 'internal' : 'bad-request' });
  });

  let cache = deps.cache;
  if (!cache) {
    const owned = new ObjectCache(deps.objects, cacheKeys(), deps.now, (key, err) => app.log.warn({ key, err }, 'object refresh failed'));
    await owned.refresh();
    owned.start();
    app.addHook('onClose', async () => owned.stop());
    cache = owned;
  }
  const data = { cache, table: deps.table, now: deps.now };

  registerHealth(app);
  registerAuthRoutes(app, { auth, devAuth: config.devAuth });
  await app.register(
    async (api) => {
      api.addHook('onRequest', requireUser({ auth, devAuth: config.devAuth }));
      registerMe(api);
      registerSnapshot(api, data);
      registerCatalog(api, data);
      registerSeries(api, data);
      registerStatus(api, data);
    },
    { prefix: '/api' },
  );
  await registerStatic(app, config.staticDir);
  return app;
}
