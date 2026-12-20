#!/usr/bin/env node
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { FileObjectStore, MemoryTableStore, awsStores } from '@spot-monitor/store';
import type { ObjectStore, TableStore } from '@spot-monitor/store';
import { buildApp } from './app.js';
import { ConfigError, loadConfig } from './config.js';
import type { Config } from './config.js';

const MIN_KEY_LENGTH = 32;

/** The cookie signing key: read once from Secrets Manager, or random for a local run. */
async function cookieKey(config: Config): Promise<Buffer> {
  if (config.cookieKeySecretId === null) return randomBytes(MIN_KEY_LENGTH);
  const { SecretsManagerClient, GetSecretValueCommand } = await import('@aws-sdk/client-secrets-manager');
  const client = new SecretsManagerClient({ region: config.region });
  const value = (await client.send(new GetSecretValueCommand({ SecretId: config.cookieKeySecretId }))).SecretString;
  if (!value || value.length < MIN_KEY_LENGTH) throw new Error(`the cookie key secret is missing or shorter than ${MIN_KEY_LENGTH} characters`);
  return Buffer.from(value, 'utf8');
}

function stores(config: Config): { objects: ObjectStore; table: TableStore } {
  if (config.dataDir !== null) {
    return { objects: new FileObjectStore(config.dataDir), table: MemoryTableStore.load(join(config.dataDir, 'table.json')) };
  }
  if (config.bucketName === null || config.tableName === null) throw new ConfigError('BUCKET_NAME and TABLE_NAME must be set');
  return awsStores({ region: config.region, bucket: config.bucketName, table: config.tableName });
}

export async function main(env: NodeJS.ProcessEnv): Promise<void> {
  const config = loadConfig(env);
  const app = await buildApp({
    config,
    ...stores(config),
    cookieKey: await cookieKey(config),
    now: () => Math.floor(Date.now() / 1000),
    logger: true,
  });
  process.on('SIGTERM', () => {
    app.log.info('shutting down on SIGTERM');
    void app.close().then(() => process.exit(0));
  });
  await app.listen({ port: config.port, host: '0.0.0.0' });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.env).catch((err: unknown) => {
    console.error(err instanceof ConfigError ? err.message : err);
    process.exit(1);
  });
}
