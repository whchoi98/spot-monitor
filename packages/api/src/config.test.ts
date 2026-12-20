import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from './config.js';

const live = {
  BUCKET_NAME: 'bucket-1',
  TABLE_NAME: 'table-1',
  COGNITO_DOMAIN: 'x.auth.ap-northeast-2.amazoncognito.com',
  COGNITO_CLIENT_ID: 'client-1',
  COGNITO_USER_POOL_ID: 'ap-northeast-2_AbCdEfGhI',
  COOKIE_KEY_SECRET_ID: 'spot-monitor/cookie-key',
  PUBLIC_BASE_URL: 'https://app.example.com/',
};

describe('loadConfig', () => {
  it('reads a deployed configuration with its defaults', () => {
    expect(loadConfig(live)).toMatchObject({
      port: 8080, region: 'ap-northeast-2', tableName: 'table-1', bucketName: 'bucket-1', dataDir: null,
      cognito: { domain: 'x.auth.ap-northeast-2.amazoncognito.com', clientId: 'client-1', userPoolId: 'ap-northeast-2_AbCdEfGhI' },
      cookieKeySecretId: 'spot-monitor/cookie-key', publicBaseUrl: 'https://app.example.com', devAuth: false,
    });
    expect(loadConfig({ ...live, PORT: '9000', AWS_REGION: 'us-east-1', STATIC_DIR: '/srv/web' })).toMatchObject({ port: 9000, region: 'us-east-1', staticDir: '/srv/web' });
  });
  it('refuses DEV_AUTH in production', () => {
    expect(() => loadConfig({ ...live, NODE_ENV: 'production', DEV_AUTH: '1' })).toThrow(/DEV_AUTH/);
    expect(() => loadConfig({ ...live, NODE_ENV: 'production', DEV_AUTH: '0' })).toThrow(/DEV_AUTH/);
  });
  it('turns on the development user with DEV_AUTH=1 outside production', () => {
    const config = loadConfig({ DEV_AUTH: '1', DATA_DIR: 'fixtures/dev-data' });
    expect(config).toMatchObject({ devAuth: true, dataDir: 'fixtures/dev-data', cognito: null, tableName: null, bucketName: null, cookieKeySecretId: null, publicBaseUrl: 'http://localhost:8080' });
  });
  it('accepts only 1 as a DEV_AUTH value', () => {
    expect(() => loadConfig({ DEV_AUTH: 'true', DATA_DIR: 'd' })).toThrow(ConfigError);
  });
  it('names a missing required value', () => {
    const { BUCKET_NAME: _b, ...noBucket } = live;
    expect(() => loadConfig(noBucket)).toThrow(/BUCKET_NAME/);
    const { COGNITO_CLIENT_ID: _c, ...noClient } = live;
    expect(() => loadConfig(noClient)).toThrow(/COGNITO_CLIENT_ID/);
    const { COOKIE_KEY_SECRET_ID: _k, ...noKey } = live;
    expect(() => loadConfig(noKey)).toThrow(/COOKIE_KEY_SECRET_ID/);
    const { PUBLIC_BASE_URL: _p, ...noBase } = live;
    expect(() => loadConfig(noBase)).toThrow(/PUBLIC_BASE_URL/);
  });
  it('does not need a bucket, a table or a key secret with DATA_DIR', () => {
    const { BUCKET_NAME: _b, TABLE_NAME: _t, COOKIE_KEY_SECRET_ID: _k, ...rest } = live;
    expect(loadConfig({ ...rest, DATA_DIR: '.local-data' })).toMatchObject({ dataDir: '.local-data', bucketName: null, tableName: null, cookieKeySecretId: null, devAuth: false });
  });
  it('refuses a port that is not a number between 1 and 65535', () => {
    expect(() => loadConfig({ ...live, PORT: 'abc' })).toThrow(/PORT/);
    expect(() => loadConfig({ ...live, PORT: '70000' })).toThrow(/PORT/);
  });
  it('refuses a public address that is not http or https', () => {
    expect(() => loadConfig({ ...live, PUBLIC_BASE_URL: 'app.example.com' })).toThrow(/PUBLIC_BASE_URL/);
  });
});
