import fastifyCookie from '@fastify/cookie';
import { createLimits, fixedExplainer, makeBedrockExplainer } from '@spot-monitor/forecast';
import type { Explainer } from '@spot-monitor/forecast';
import type { ObjectStore, TableStore } from '@spot-monitor/store';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import { createAuth, createIdTokenVerifier } from './auth.js';
import type { SessionUser } from './auth.js';
import { fakeModel } from './chat/fakeModel.js';
import { createChatLimits } from './chat/limits.js';
import { bedrockModel, type ChatModel } from './chat/model.js';
import { toolData } from './chat/toolData.js';
import type { Config } from './config.js';
import { createForecastData } from './data/forecast.js';
import { ObjectCache, cacheKeys } from './data/objectCache.js';
import { createPresence } from './data/presence.js';
import { createVisitorPass } from './data/visitorPass.js';
import { registerHeaders } from './plugins/headers.js';
import { registerRateLimit } from './plugins/rateLimit.js';
import { registerSession, requireUser } from './plugins/session.js';
import { registerStatic } from './plugins/static.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerCatalog } from './routes/catalog.js';
import { registerChat } from './routes/chat.js';
import { registerForecast } from './routes/forecast.js';
import { registerHealth } from './routes/health.js';
import { registerMe } from './routes/me.js';
import { registerPresence } from './routes/presence.js';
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
  /** log as JSON lines: `true` writes to stdout, a destination receives each line */
  logger?: boolean | { write(line: string): void };
  /** snapshots and catalog in memory; without one the app creates its own and refreshes it every minute */
  cache?: ObjectCache;
  /**
   * What writes the explanation of a forecast. Without one it is the model on Amazon Bedrock, or
   * the fixed sentences when the server reads its data from a folder (a local run, the screen tests).
   */
  explainer?: Explainer;
  /** the model of the chat; without one it is Haiku on Amazon Bedrock, or the scripted model when the configuration asks for it */
  chatModel?: ChatModel;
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

/** Builds the explainer at its first call, so a server that is never asked for an explanation builds no client. */
function lazyExplainer(make: () => Explainer): Explainer {
  let made: Explainer | null = null;
  return { explain: (input) => (made ??= make()).explain(input) };
}

/** The window the requests of one address to /api are counted in. The number comes from the configuration. */
const API_WINDOW_SEC = 60;

/**
 * Builds the HTTP app. /healthz, the login paths and the static files answer without a session.
 * With `access: 'login'` every route of the /api scope goes through requireUser first; with
 * `access: 'public'` the scope answers anyone, there is no /api/me and the login paths lead to '/'.
 * Either way an address can ask the /api scope only so often.
 */
export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const { config } = deps;
  const app = Fastify({
    logger: deps.logger ? { ...loggerOptions, level: config.logLevel, ...(typeof deps.logger === 'object' ? { stream: deps.logger } : {}) } : false,
  });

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
  const forecast = createForecastData(data);
  const explainer =
    deps.explainer ??
    (config.dataDir !== null ? fixedExplainer() : lazyExplainer(() => makeBedrockExplainer({ region: config.region, effort: config.forecast.effort })));

  registerHealth(app);
  const open = config.access === 'public';
  registerAuthRoutes(app, { auth, devAuth: config.devAuth || open });
  await app.register(
    async (api) => {
      registerRateLimit(api, { limit: config.apiRequestsPerMinute, windowSec: API_WINDOW_SEC, now: deps.now });
      if (!open) {
        api.addHook('onRequest', requireUser({ auth, devAuth: config.devAuth }));
        registerMe(api);
      }
      registerSnapshot(api, data);
      registerCatalog(api, data);
      registerSeries(api, data);
      const forecastLimits = createLimits({ table: deps.table, now: deps.now, perDay: config.forecast.perDay, perVisitorHour: config.forecast.perVisitorHour });
      const limits = createChatLimits({ table: deps.table, chat: config.chat, now: deps.now });
      registerStatus(api, { ...data, open, forecastUsage: () => forecastLimits.usage(), chatUsage: () => limits.usage() });
      const pass = createVisitorPass({ key: deps.cookieKey, now: deps.now });
      registerPresence(api, { presence: createPresence({ table: deps.table, key: deps.cookieKey, now: deps.now }), pass });
      registerForecast(api, { ...data, forecast, limits: forecastLimits, explainer, pass, cacheSec: config.forecast.cacheSec, perAddressDay: config.forecast.perAddressDay });
      const chatModel = deps.chatModel ?? (config.chat.fakeModel ? fakeModel() : bedrockModel({ region: config.region, chat: config.chat }));
      // the history tool asks this app's own series route, so that route's read limits hold for the chat;
      // the forecast tool reads the stored forecast as the forecast screen does, and never the explainer
      const inject = async (url: string, headers: Record<string, string>): Promise<{ statusCode: number; body: string }> => {
        const res = await app.inject({ method: 'GET', url, headers });
        return { statusCode: res.statusCode, body: res.body };
      };
      registerChat(api, { limits, pass, model: chatModel, data: toolData({ cache, inject, forecast: (type, region) => forecast.readForecast(type, region), now: deps.now }), chat: config.chat, now: deps.now });
    },
    { prefix: '/api' },
  );
  await registerStatic(app, config.staticDir);
  return app;
}
