import { describe, expect, it } from 'vitest';
import { CHAT_DEFAULTS, ConfigError, loadConfig } from './config.js';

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
  it('lets 300 explanations be made a day, 10 by one visitor an hour and 20 by one address a day, keeps one for 12 hours and asks with medium effort, unless the environment says otherwise', () => {
    expect(loadConfig(live).forecast).toEqual({ perDay: 300, perVisitorHour: 10, perAddressDay: 20, cacheSec: 43_200, effort: 'medium' });
    expect(loadConfig({ ...live, FORECAST_PER_DAY: '50', FORECAST_PER_VISITOR_HOUR: '3', FORECAST_PER_ADDRESS_DAY: '5', FORECAST_CACHE_HOURS: '6', FORECAST_EFFORT: 'high' }).forecast).toEqual({
      perDay: 50, perVisitorHour: 3, perAddressDay: 5, cacheSec: 21_600, effort: 'high',
    });
    expect(loadConfig({ ...live, FORECAST_PER_DAY: '0', FORECAST_PER_VISITOR_HOUR: '0' }).forecast).toMatchObject({ perDay: 0, perVisitorHour: 0 });
  });
  it('refuses a forecast limit that is not a whole number in its range and an effort it does not know, by name', () => {
    const wrong = [['FORECAST_PER_DAY', '-1'], ['FORECAST_PER_DAY', '1.5'], ['FORECAST_PER_DAY', '100001'], ['FORECAST_PER_VISITOR_HOUR', 'x'], ['FORECAST_PER_ADDRESS_DAY', '0'], ['FORECAST_PER_ADDRESS_DAY', '100001'], ['FORECAST_PER_ADDRESS_DAY', '2.5'], ['FORECAST_CACHE_HOURS', '0'], ['FORECAST_CACHE_HOURS', '721'], ['FORECAST_EFFORT', 'max']] as const;
    for (const [name, value] of wrong) {
      expect(() => loadConfig({ ...live, [name]: value }), `${name}=${value}`).toThrow(ConfigError);
      expect(() => loadConfig({ ...live, [name]: value }), `${name}=${value}`).toThrow(name);
    }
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
  it('asks for a login unless ACCESS says the site is public', () => {
    expect(loadConfig(live).access).toBe('login');
    expect(loadConfig({ ...live, ACCESS: 'login' }).access).toBe('login');
    expect(() => loadConfig({ ...live, ACCESS: 'open' })).toThrow(/ACCESS/);
  });
  it('logs warnings and errors only on a public site and every request behind the login, unless LOG_LEVEL says otherwise', () => {
    expect(loadConfig(live).logLevel).toBe('info');
    expect(loadConfig({ ...live, ACCESS: 'public' }).logLevel).toBe('warn');
    expect(loadConfig({ ...live, ACCESS: 'public', LOG_LEVEL: 'info' }).logLevel).toBe('info');
    expect(loadConfig({ ...live, LOG_LEVEL: 'warn' }).logLevel).toBe('warn');
    expect(() => loadConfig({ ...live, LOG_LEVEL: 'debug' })).toThrow('LOG_LEVEL must be info or warn');
  });
  it('lets an address ask the API 240 times a minute unless RATE_LIMIT_PER_MINUTE says another number', () => {
    expect(loadConfig(live).apiRequestsPerMinute).toBe(240);
    expect(loadConfig({ ...live, RATE_LIMIT_PER_MINUTE: '5000' }).apiRequestsPerMinute).toBe(5000);
    for (const bad of ['0', '-1', '1.5', 'many', '1000001']) {
      expect(() => loadConfig({ ...live, RATE_LIMIT_PER_MINUTE: bad }), bad).toThrow('RATE_LIMIT_PER_MINUTE must be a whole number between 1 and 1000000');
    }
  });
  it('needs no login service for a public site, and still the cookie key of the visitor count', () => {
    const open = loadConfig({ BUCKET_NAME: 'bucket-1', TABLE_NAME: 'table-1', COOKIE_KEY_SECRET_ID: 'spot-monitor/cookie-key', ACCESS: 'public' });
    expect(open).toMatchObject({ access: 'public', cognito: null, cookieKeySecretId: 'spot-monitor/cookie-key', publicBaseUrl: 'http://localhost:8080', devAuth: false });
    // the values of the login service may stay in the environment: they are not read
    expect(loadConfig({ ...live, ACCESS: 'public' })).toMatchObject({ access: 'public', cognito: null, publicBaseUrl: 'https://app.example.com' });
    expect(() => loadConfig({ BUCKET_NAME: 'bucket-1', TABLE_NAME: 'table-1', ACCESS: 'public' })).toThrow(/COOKIE_KEY_SECRET_ID/);
  });
});

describe('loadConfig: the chat', () => {
  const local = { DATA_DIR: 'fixtures/dev-data', ACCESS: 'public' };

  it('is on with the limits of the plan and the model settings the measurement chose', () => {
    expect(loadConfig(live).chat).toEqual({
      enabled: true, perVisitor: 30, perAddress: 90, windowSec: 600, perAddressDay: 200, perDay: 2000, maxConcurrent: 8,
      model: 'global.anthropic.claude-haiku-5-5', effort: 'medium', thinking: 'disabled', fakeModel: false,
    });
    expect(loadConfig(live).chat).toEqual(CHAT_DEFAULTS);
  });
  it('reads every value from the environment', () => {
    const chat = loadConfig({
      ...live, CHAT_ENABLED: '0', CHAT_PER_VISITOR: '5', CHAT_PER_ADDRESS: '9', CHAT_WINDOW_SEC: '60', CHAT_PER_ADDRESS_DAY: '50', CHAT_PER_DAY: '100', CHAT_MAX_CONCURRENT: '2',
      CHAT_MODEL: 'global.anthropic.claude-haiku-5-5-v2', CHAT_EFFORT: 'low', CHAT_THINKING: 'adaptive',
    }).chat;
    expect(chat).toEqual({
      enabled: false, perVisitor: 5, perAddress: 9, windowSec: 60, perAddressDay: 50, perDay: 100, maxConcurrent: 2,
      model: 'global.anthropic.claude-haiku-5-5-v2', effort: 'low', thinking: 'adaptive', fakeModel: false,
    });
    expect(loadConfig({ ...live, CHAT_ENABLED: '1' }).chat.enabled).toBe(true);
  });
  it('refuses a limit that is not a whole number above zero', () => {
    for (const name of ['CHAT_PER_VISITOR', 'CHAT_PER_ADDRESS', 'CHAT_WINDOW_SEC', 'CHAT_PER_ADDRESS_DAY', 'CHAT_PER_DAY', 'CHAT_MAX_CONCURRENT']) {
      for (const bad of ['0', '-1', '1.5', 'many', '1e3', '1000001']) {
        expect(() => loadConfig({ ...live, [name]: bad }), `${name}=${bad}`).toThrow(new ConfigError(`${name} must be a whole number between 1 and 1000000`));
      }
    }
  });
  it('refuses a switch, an effort, a thinking setting or a model name it does not know', () => {
    expect(() => loadConfig({ ...live, CHAT_ENABLED: 'yes' })).toThrow('CHAT_ENABLED must be 1 or 0');
    // the measured choice was between low and medium: a higher effort makes every answer slower and dearer
    expect(() => loadConfig({ ...live, CHAT_EFFORT: 'high' })).toThrow('CHAT_EFFORT must be low or medium');
    expect(() => loadConfig({ ...live, CHAT_THINKING: 'enabled' })).toThrow('CHAT_THINKING must be adaptive or disabled');
    expect(() => loadConfig({ ...live, CHAT_MODEL: 'a model' })).toThrow(/CHAT_MODEL/);
  });
  it('takes the fake model only for a local run outside production', () => {
    expect(loadConfig({ ...local, CHAT_FAKE_MODEL: '1' }).chat.fakeModel).toBe(true);
    expect(loadConfig(local).chat.fakeModel).toBe(false);
    expect(() => loadConfig({ ...local, CHAT_FAKE_MODEL: '1', NODE_ENV: 'production' })).toThrow('CHAT_FAKE_MODEL must not be set when NODE_ENV is production');
    expect(() => loadConfig({ ...local, CHAT_FAKE_MODEL: '0', NODE_ENV: 'production' })).toThrow(/CHAT_FAKE_MODEL/);
    // a deployed server reads the table and the bucket: there the answers come from the model
    expect(() => loadConfig({ ...live, CHAT_FAKE_MODEL: '1' })).toThrow('CHAT_FAKE_MODEL needs DATA_DIR: it is for a local run');
    expect(() => loadConfig({ ...local, CHAT_FAKE_MODEL: 'true' })).toThrow('CHAT_FAKE_MODEL must be 1 or unset');
  });
});
