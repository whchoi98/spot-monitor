import { fileURLToPath } from 'node:url';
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

  const portRaw = get('PORT') ?? '8080';
  const port = Number(portRaw);
  if (!/^\d+$/.test(portRaw) || port < 1 || port > 65535) throw new ConfigError('PORT must be a number between 1 and 65535');

  const dataDir = get('DATA_DIR');
  const stores = 'or set DATA_DIR for a local run';
  const tableName = dataDir === null ? required('TABLE_NAME', stores) : null;
  const bucketName = dataDir === null ? required('BUCKET_NAME', stores) : null;

  const login = 'or set DEV_AUTH=1 for a local run';
  const cognito = devAuth
    ? null
    : {
        domain: required('COGNITO_DOMAIN', login),
        clientId: required('COGNITO_CLIENT_ID', login),
        userPoolId: required('COGNITO_USER_POOL_ID', login),
      };
  // A local run signs cookies with a random key; a deployed one reads the key from Secrets Manager.
  const cookieKeySecretId = devAuth || dataDir !== null ? null : required('COOKIE_KEY_SECRET_ID', 'the secret that holds the cookie signing key');

  const publicBaseUrl = (devAuth ? (get('PUBLIC_BASE_URL') ?? `http://localhost:${port}`) : required('PUBLIC_BASE_URL', 'the address the browser uses')).replace(/\/+$/, '');
  if (!/^https?:\/\/[^/]+$/.test(publicBaseUrl)) throw new ConfigError('PUBLIC_BASE_URL must be an http or https origin without a path');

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
  };
}
