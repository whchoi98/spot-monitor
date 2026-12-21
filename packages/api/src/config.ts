import { fileURLToPath } from 'node:url';
import { effortOf } from '@spot-monitor/forecast';
import type { Effort } from '@spot-monitor/forecast';
import { HOME_REGION } from '@spot-monitor/shared';

export interface Config {
  port: number;
  region: string;
  tableName: string | null;
  bucketName: string | null;
  /** local data folder used instead of S3 and DynamoDB */
  dataDir: string | null;
  cognito: { domain: string; clientId: string; userPoolId: string } | null;
  cookieKeySecretId: string | null;
  /** address the browser uses, without a trailing slash */
  publicBaseUrl: string;
  staticDir: string;
  /** every request is the development user; never in production */
  devAuth: boolean;
  /** 'public': the API answers without a session and there is no sign-in; 'login': the hosted sign-in */
  access: 'public' | 'login';
  /** requests of one address to /api in one minute before it is refused */
  apiRequestsPerMinute: number;
  /** 'info' logs every request; 'warn' logs refusals and failures only */
  logLevel: 'info' | 'warn';
  /**
   * The explanations of the forecasts: how many may be made a UTC day for everyone and an hour for
   * one visitor, how long one is returned as it is, and the effort the model is asked with.
   */
  forecast: { perDay: number; perVisitorHour: number; cacheSec: number; effort: Effort };
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

/** Reads the configuration from the environment. Throws a ConfigError that names what is wrong. */
export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const get = (name: string): string | null => {
    const value = env[name]?.trim();
    return value ? value : null;
  };
  const required = (name: string, why: string): string => {
    const value = get(name);
    if (value === null) throw new ConfigError(`${name} must be set (${why})`);
    return value;
  };

  const devAuthRaw = get('DEV_AUTH');
  if (devAuthRaw !== null && env['NODE_ENV'] === 'production') throw new ConfigError('DEV_AUTH must not be set when NODE_ENV is production');
  if (devAuthRaw !== null && devAuthRaw !== '1') throw new ConfigError('DEV_AUTH must be 1 or unset');
  const devAuth = devAuthRaw === '1';

  const accessRaw = get('ACCESS') ?? 'login';
  if (accessRaw !== 'public' && accessRaw !== 'login') throw new ConfigError('ACCESS must be public or login');
  /** nobody signs in: a local run with the development user, or a public site */
  const open = devAuth || accessRaw === 'public';

  // A screen asks about ten times a minute. A run where every request comes from one address
  // (the screen tests) sets its own number.
  const limitRaw = get('RATE_LIMIT_PER_MINUTE') ?? '240';
  const apiRequestsPerMinute = Number(limitRaw);
  if (!/^\d+$/.test(limitRaw) || apiRequestsPerMinute < 1 || apiRequestsPerMinute > 1_000_000) {
    throw new ConfigError('RATE_LIMIT_PER_MINUTE must be a whole number between 1 and 1000000');
  }

  // The cluster ships the log of every Pod to a log service that bills by volume. Behind the login
  // few people ask; a public site is asked by anyone, so there a request leaves no line.
  const logLevel = get('LOG_LEVEL') ?? (accessRaw === 'public' ? 'warn' : 'info');
  if (logLevel !== 'info' && logLevel !== 'warn') throw new ConfigError('LOG_LEVEL must be info or warn');

  const portRaw = get('PORT') ?? '8080';
  const port = Number(portRaw);
  if (!/^\d+$/.test(portRaw) || port < 1 || port > 65535) throw new ConfigError('PORT must be a number between 1 and 65535');

  const dataDir = get('DATA_DIR');
  const stores = 'or set DATA_DIR for a local run';
  const tableName = dataDir === null ? required('TABLE_NAME', stores) : null;
  const bucketName = dataDir === null ? required('BUCKET_NAME', stores) : null;

  const login = 'or set DEV_AUTH=1 for a local run';
  const cognito = open
    ? null
    : {
        domain: required('COGNITO_DOMAIN', login),
        clientId: required('COGNITO_CLIENT_ID', login),
        userPoolId: required('COGNITO_USER_POOL_ID', login),
      };
  // A local run signs cookies with a random key; a deployed one reads the key from Secrets Manager.
  // A public site signs the cookie of the visitor count with it.
  const cookieKeySecretId = devAuth || dataDir !== null ? null : required('COOKIE_KEY_SECRET_ID', 'the secret that holds the cookie signing key');

  const publicBaseUrl = (open ? (get('PUBLIC_BASE_URL') ?? `http://localhost:${port}`) : required('PUBLIC_BASE_URL', 'the address the browser uses')).replace(/\/+$/, '');
  if (!/^https?:\/\/[^/]+$/.test(publicBaseUrl)) throw new ConfigError('PUBLIC_BASE_URL must be an http or https origin without a path');

  const whole = (name: string, fallback: number, min: number, max: number): number => {
    const raw = get(name) ?? String(fallback);
    const value = Number(raw);
    if (!/^\d+$/.test(raw) || value < min || value > max) throw new ConfigError(`${name} must be a whole number between ${min} and ${max}`);
    return value;
  };
  let effort: Effort;
  try {
    effort = effortOf(get('FORECAST_EFFORT') ?? undefined);
  } catch (err) {
    throw new ConfigError(err instanceof Error ? err.message : String(err));
  }
  // 0 turns the explanations off: every request is refused by the limit and no model is called
  const forecast = {
    perDay: whole('FORECAST_PER_DAY', 300, 0, 100_000),
    perVisitorHour: whole('FORECAST_PER_VISITOR_HOUR', 10, 0, 1000),
    cacheSec: whole('FORECAST_CACHE_HOURS', 12, 1, 720) * 3600,
    effort,
  };

  return {
    port,
    region: get('AWS_REGION') ?? HOME_REGION,
    tableName,
    bucketName,
    dataDir,
    cognito,
    cookieKeySecretId,
    publicBaseUrl,
    staticDir: get('STATIC_DIR') ?? fileURLToPath(new URL('../../web/dist', import.meta.url)),
    devAuth,
    access: accessRaw,
    apiRequestsPerMinute,
    logLevel,
    forecast,
  };
}
