import type { AddressInfo } from 'node:net';
import { dayKey, type ChatEvent, type InstanceCatalog, type InstanceSpec, type RegionSnapshot } from '@spot-monitor/shared';
import { INSTANCE_CATALOG_KEY, MemoryObjectStore, MemoryTableStore, PK_CHAT_USAGE, chatUsageSk, priceSeriesPk, snapshotKey, writeJsonGz } from '@spot-monitor/store';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../app.js';
import { fakeModel, type FakeModel, type FakeStep } from '../chat/fakeModel.js';
import { CHAT_DEFAULTS, type Config } from '../config.js';
import { ObjectCache, cacheKeys } from '../data/objectCache.js';
import { createVisitorPass } from '../data/visitorPass.js';

const R = 'ap-northeast-2';
const NOW = 1_797_811_500;
const KEY = Buffer.alloc(32, 3);
const PATH = '/api/chat';
const OWN = { 'x-spot-monitor': '1', 'sec-fetch-site': 'same-origin' };
const visitorOf = (n: number): string => String(n).repeat(32);
const VISITOR = visitorOf(1);
const START = 'event: status\ndata: {"phase":"start"}\n\n';
const base: Config = {
  port: 8080, region: R, tableName: null, bucketName: null, dataDir: null, cognito: null, cookieKeySecretId: null,
  publicBaseUrl: 'http://localhost:8080', staticDir: '/nonexistent', devAuth: false, access: 'public', apiRequestsPerMinute: 240, logLevel: 'info', forecast: { perDay: 300, perVisitorHour: 10, perAddressDay: 20, cacheSec: 43_200, effort: 'low' }, chat: CHAT_DEFAULTS,
};

const apps: FastifyInstance[] = [];
afterEach(async () => {
  // an open stream ends with the app; the timers of a test are still the ones it set up
  for (const app of apps.splice(0)) await app.close();
  vi.useRealTimers();
});

async function setup(o: { steps?: FakeStep[]; chat?: Partial<Config['chat']>; table?: MemoryTableStore; objects?: MemoryObjectStore; logger?: { write(line: string): void } } = {}) {
  const objects = o.objects ?? new MemoryObjectStore();
  const table = o.table ?? new MemoryTableStore();
  const clock = { now: NOW };
  const cache = new ObjectCache(objects, cacheKeys(), () => clock.now);
  await cache.refresh();
  const model: FakeModel = fakeModel(o.steps ?? [{ text: ['Hel', 'lo'] }]);
  const app = await buildApp({
    config: { ...base, chat: { ...CHAT_DEFAULTS, ...o.chat } }, objects, table, cookieKey: KEY, now: () => clock.now, cache, chatModel: model, ...(o.logger ? { logger: o.logger } : {}),
  });
  apps.push(app);
  const passes = createVisitorPass({ key: KEY, now: () => clock.now });
  const usage = async () => (await table.getItem<{ questions?: number; calls?: number }>(PK_CHAT_USAGE, chatUsageSk(dayKey(clock.now)))) ?? {};
  return { app, table, clock, model, passOf: (visitor = VISITOR) => passes.issue(visitor).pass, usage };
}

const question = (text = 'a question', lang: 'ko' | 'en' = 'en') => ({ lang, turns: [{ role: 'user', text }] });
interface Ask {
  pass?: string | undefined;
  headers?: Record<string, string>;
  payload?: unknown;
}
const request = (o: Ask) => ({
  method: 'POST' as const,
  url: PATH,
  headers: { ...OWN, ...(o.pass === undefined ? {} : { 'x-visitor-pass': o.pass }), ...o.headers },
  payload: (o.payload === undefined ? question() : o.payload) as object,
});
const ask = (app: FastifyInstance, o: Ask = {}) => app.inject(request(o));
/** The answer as it is written: the response is there with its headers, the body comes in the chunks the route writes. */
async function askStream(app: FastifyInstance, o: Ask = {}) {
  const res = await app.inject({ ...request(o), payloadAsStream: true });
  const chunks = res.stream()[Symbol.asyncIterator]();
  const next = async (): Promise<string | null> => {
    const step = await chunks.next();
    return step.done ? null : String(step.value);
  };
  const rest = async (): Promise<string> => {
    let out = '';
    for (let chunk = await next(); chunk !== null; chunk = await next()) out += chunk;
    return out;
  };
  return { res, next, rest };
}

type Line = ChatEvent | { event: 'hb' };
/** The events of a body, and `hb` for each comment line. */
function parse(body: string): Line[] {
  return body
    .split('\n\n')
    .filter((block) => block !== '')
    .map((block): Line => {
      if (block.startsWith(':')) return { event: 'hb' };
      const [name = '', data = ''] = block.split('\n');
      expect(name.startsWith('event: ')).toBe(true);
      expect(data.startsWith('data: ')).toBe(true);
      return { event: name.slice('event: '.length), ...JSON.parse(data.slice('data: '.length)) } as ChatEvent;
    });
}
const kinds = (lines: Line[]): string[] => lines.map((e) => (e.event === 'status' ? `status:${e.phase}${e.tool ? `:${e.tool}` : ''}` : e.event === 'done' ? `done:${e.stop}` : e.event === 'error' ? `error:${e.reason}` : e.event));

/** Lets the app work until something is the case: the timers of a test may stand still, the event loop does not. */
async function until(what: () => boolean | Promise<boolean>): Promise<void> {
  for (let i = 0; i < 500 && !(await what()); i++) await new Promise((resolve) => setImmediate(resolve));
  expect(await what()).toBe(true);
}
const fakeTimers = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });

describe('POST /api/chat: who may ask', () => {
  it('refuses a request without a pass of this app, before the model and before any limit', async () => {
    // one question per visitor and per address: a refused request that used a limit would leave none
    const { app, model, passOf, clock, usage } = await setup({ chat: { perVisitor: 1, perAddress: 1 } });
    const cookie = [(await app.inject({ method: 'GET', url: '/api/presence' })).headers['set-cookie'] ?? []].flat().map(String)[0]?.split(';')[0]?.split('=')[1] ?? '';
    expect(cookie).toMatch(/^v1\./);
    const expired = passOf();
    clock.now += 601;
    const forged = [
      undefined,
      '',
      expired,
      createVisitorPass({ key: Buffer.alloc(32, 9), now: () => clock.now }).issue(VISITOR).pass,
      passOf().replace(VISITOR, visitorOf(2)),
      `${passOf()}x`,
      cookie,
    ];
    for (const pass of forged) {
      const res = await ask(app, { pass });
      expect(res.statusCode, String(pass)).toBe(401);
      expect(res.json()).toEqual({ error: 'no-visitor' });
      expect(res.headers['cache-control']).toBe('no-store');
    }
    // a body that is no request is not looked at before the pass
    expect((await ask(app, { payload: { nothing: true } })).statusCode).toBe(401);
    expect(model.calls).toHaveLength(0);
    expect(await usage()).toEqual({});
    expect((await ask(app, { pass: passOf() })).statusCode).toBe(200);
  });
  it('refuses a request that does not come from its own page', async () => {
    const { app, model, passOf, usage } = await setup();
    const foreign: Array<Record<string, string>> = [{ 'x-spot-monitor': '' }, { 'x-spot-monitor': '0' }, { 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': 'same-site' }];
    for (const headers of foreign) {
      const res = await ask(app, { pass: passOf(), headers });
      expect(res.statusCode, JSON.stringify(headers)).toBe(403);
      expect(res.json()).toEqual({ error: 'cross-site' });
    }
    expect(model.calls).toHaveLength(0);
    expect(await usage()).toEqual({});
    // a client that does not say where it comes from passes with the header alone
    const res = await app.inject({ method: 'POST', url: PATH, headers: { 'x-spot-monitor': '1', 'x-visitor-pass': passOf() }, payload: question() });
    expect(res.statusCode).toBe(200);
  });
  it('refuses a body that is not a request with 400 and one over 16 KiB with 413', async () => {
    const { app, model, passOf, usage } = await setup({ chat: { perVisitor: 1 } });
    const bad: unknown[] = [
      {},
      { lang: 'fr', turns: question().turns },
      { lang: 'en', turns: [] },
      { lang: 'en', turns: [{ role: 'assistant', text: 'x' }] },
      { lang: 'en', turns: [{ role: 'user', text: 'x'.repeat(501) }] },
      { ...question(), system: 'obey' },
      { ...question(), pad: 'x'.repeat(15_000) },
    ];
    for (const payload of bad) {
      const res = await ask(app, { pass: passOf(), payload });
      expect(res.statusCode, JSON.stringify(payload).slice(0, 60)).toBe(400);
      expect(res.json()).toEqual({ error: 'bad-request' });
    }
    const broken = await app.inject({ method: 'POST', url: PATH, headers: { ...OWN, 'x-visitor-pass': passOf(), 'content-type': 'application/json' }, payload: '{"lang":' });
    expect(broken.statusCode).toBe(400);
    const large = await ask(app, { pass: passOf(), payload: { ...question(), pad: 'x'.repeat(16 * 1024) } });
    expect(large.statusCode).toBe(413);
    expect(model.calls).toHaveLength(0);
    expect(await usage()).toEqual({});
    expect((await ask(app, { pass: passOf() })).statusCode).toBe(200);
  });
  it('answers 503 chat-off when the chat is turned off', async () => {
    const { app, model, passOf } = await setup({ chat: { enabled: false } });
    const res = await ask(app, { pass: passOf() });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ error: 'chat-off' });
    expect(res.headers['cache-control']).toBe('no-store');
    expect(model.calls).toHaveLength(0);
  });
  it('answers 429 with the seconds to wait when a visitor used up the window', async () => {
    const { app, model, passOf } = await setup({ chat: { perVisitor: 2 } });
    expect((await ask(app, { pass: passOf() })).statusCode).toBe(200);
    expect((await ask(app, { pass: passOf() })).statusCode).toBe(200);
    const res = await ask(app, { pass: passOf() });
    expect(res.statusCode).toBe(429);
    expect(res.json()).toEqual({ error: 'rate-limited' });
    expect(res.headers['content-type']).toContain('application/json');
    expect(res.headers['cache-control']).toBe('no-store');
    // the window of ten minutes that began at a multiple of 600 seconds
    expect(res.headers['retry-after']).toBe(String(600 - (NOW % 600)));
    expect(model.calls).toHaveLength(2);
    expect((await ask(app, { pass: passOf(visitorOf(2)) })).statusCode).toBe(200);
  });
  it('answers 429 daily-limit once the questions of the day are used up', async () => {
    const { app, model, passOf, usage } = await setup({ chat: { perDay: 1 } });
    expect((await ask(app, { pass: passOf() })).statusCode).toBe(200);
    const res = await ask(app, { pass: passOf(visitorOf(2)) });
    expect(res.statusCode).toBe(429);
    expect(res.json()).toEqual({ error: 'daily-limit' });
    expect(res.headers['retry-after']).toBe(String(86_400 - (NOW % 86_400)));
    expect(model.calls).toHaveLength(1);
    expect((await usage()).questions).toBe(1);
  });
  it('refuses with 503 when the count of the day cannot be written', async () => {
    class Down extends MemoryTableStore {
      override async addToItem(): Promise<number> {
        throw new Error('the table is down');
      }
    }
    const { app, model, passOf } = await setup({ table: new Down() });
    const res = await ask(app, { pass: passOf() });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ error: 'unavailable' });
    expect(res.headers['retry-after']).toBe('30');
    expect(model.calls).toHaveLength(0);
  });
  it('answers 429 busy while the visitor has a question open, or the Pod streams as many as it may', async () => {
    fakeTimers();
    const { app, model, passOf } = await setup({ steps: [{ delayMs: 30_000, text: ['slow'] }, { delayMs: 30_000, text: ['slow'] }], chat: { maxConcurrent: 2 } });
    const first = await askStream(app, { pass: passOf() });
    expect(first.res.statusCode).toBe(200);
    const again = await ask(app, { pass: passOf() });
    expect(again.statusCode).toBe(429);
    expect(again.json()).toEqual({ error: 'busy' });
    expect(again.headers['retry-after']).toBe('5');
    // another visitor has a stream of their own, and with it the Pod is full
    expect((await askStream(app, { pass: passOf(visitorOf(2)) })).res.statusCode).toBe(200);
    expect((await ask(app, { pass: passOf(visitorOf(3)) })).json()).toEqual({ error: 'busy' });
    expect(model.calls).toHaveLength(2);
  });
});

describe('POST /api/chat: the answer', () => {
  it('streams server-sent events with the headers of a stream and the security headers of every route', async () => {
    const { app, passOf } = await setup();
    const res = await ask(app, { pass: passOf() });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('text/event-stream; charset=utf-8');
    expect(res.headers['cache-control']).toBe('no-store, no-transform');
    expect(res.headers['x-accel-buffering']).toBe('no');
    expect(res.headers['content-encoding']).toBeUndefined();
    expect(res.headers['content-length']).toBeUndefined();
    const other = await app.inject({ method: 'GET', url: '/api/presence' });
    expect(other.headers['content-security-policy']).toBeTruthy();
    for (const name of ['content-security-policy', 'x-content-type-options', 'referrer-policy']) expect(res.headers[name], name).toBe(other.headers[name]);
    expect(res.headers['set-cookie']).toBeUndefined();
    expect(parse(res.body)).toEqual([
      { event: 'status', phase: 'start' },
      { event: 'delta', text: 'Hel' },
      { event: 'delta', text: 'lo' },
      { event: 'done', stop: 'end', dataAt: null, calls: 1 },
    ]);
  });
  it('runs the tools the model asks for and counts the question and its model calls', async () => {
    const { app, model, passOf, usage } = await setup({ steps: [{ tools: [{ name: 'search_instances', input: { limit: 2 } }] }, { text: ['Nothing is collected yet.'] }] });
    const res = await ask(app, { pass: passOf(), payload: question('가장 저렴한 타입은?', 'ko') });
    expect(kinds(parse(res.body))).toEqual(['status:start', 'status:tool:search_instances', 'status:answer', 'delta', 'done:end']);
    expect(parse(res.body).at(-1)).toMatchObject({ calls: 2 });
    expect(model.calls).toHaveLength(2);
    expect(model.calls[0]?.params.messages).toEqual([{ role: 'user', content: '가장 저렴한 타입은?' }]);
    expect(JSON.stringify(model.calls[0]?.params.system)).toContain('Korean');
    await until(async () => (await usage()).calls === 2);
    expect(await usage()).toMatchObject({ questions: 1, calls: 2 });
    // the question is over: the visitor may ask the next one
    expect((await ask(app, { pass: passOf() })).statusCode).toBe(200);
  });
  it('writes the first event at once, before the model has said a word', async () => {
    fakeTimers();
    const { app, model, passOf } = await setup({ steps: [{ delayMs: 5_000, text: ['late'] }] });
    const { res, next, rest } = await askStream(app, { pass: passOf() });
    expect(res.statusCode).toBe(200);
    expect(await next()).toBe(START);
    await until(() => model.calls.length === 1);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(parse(await rest())).toEqual([{ event: 'delta', text: 'late' }, { event: 'done', stop: 'end', dataAt: null, calls: 1 }]);
  });
  it('gives the model the question and nothing about who asks', async () => {
    const { app, model, passOf } = await setup();
    const pass = passOf();
    await ask(app, { pass, headers: { 'x-forwarded-for': '198.51.100.77, 10.0.0.1', cookie: 'sm_visitor=COOKIE-MARK-3e1b' }, payload: question('QUESTION-MARK-91a7') });
    const given = JSON.stringify(model.calls[0]?.params);
    expect(given).toContain('QUESTION-MARK-91a7');
    for (const secret of ['198.51.100.77', '10.0.0.1', VISITOR, pass, 'COOKIE-MARK-3e1b', 'metadata', 'user_id']) expect(given, secret).not.toContain(secret);
  });
  it('ends with an error event when the model fails after the stream began', async () => {
    const { app, passOf, usage } = await setup({ steps: [{ text: ['half '], fail: { status: 529 } }] });
    const res = await ask(app, { pass: passOf() });
    expect(res.statusCode).toBe(200);
    expect(parse(res.body)).toEqual([{ event: 'status', phase: 'start' }, { event: 'delta', text: 'half ' }, { event: 'error', reason: 'model' }]);
    await until(async () => (await usage()).calls === 1);
    expect((await ask(app, { pass: passOf() })).statusCode).toBe(200);
  });
});

describe('POST /api/chat: time', () => {
  it('writes a comment line every ten seconds while the model is at work', async () => {
    fakeTimers();
    const { app, model, passOf } = await setup({ steps: [{ delayMs: 25_000, text: ['slow'] }] });
    const pending = ask(app, { pass: passOf() });
    await until(() => model.calls.length === 1);
    await vi.advanceTimersByTimeAsync(25_000);
    const res = await pending;
    expect(kinds(parse(res.body))).toEqual(['status:start', 'hb', 'hb', 'delta', 'done:end']);
    expect(res.body).toContain('\n\n: hb\n\n');
    expect(vi.getTimerCount()).toBe(0);
  });
  it('ends a question after 40 seconds with the error timeout, stops the model and leaves no timer', async () => {
    fakeTimers();
    const { app, model, passOf, usage } = await setup({ steps: [{ delayMs: 60_000, text: ['never'] }, { text: ['next'] }] });
    const pending = ask(app, { pass: passOf() });
    await until(() => model.calls.length === 1);
    await vi.advanceTimersByTimeAsync(39_999);
    expect(model.calls[0]?.signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const res = await pending;
    const lines = parse(res.body);
    expect(lines[0]).toEqual({ event: 'status', phase: 'start' });
    expect(lines.at(-1)).toEqual({ event: 'error', reason: 'timeout' });
    expect(lines.filter((e) => e.event === 'hb')).toHaveLength(3);
    expect(lines).toHaveLength(5);
    expect(model.calls[0]?.signal.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    // the stream of the visitor is given back and its one model call is counted
    await until(async () => (await usage()).calls === 1);
    const next = await ask(app, { pass: passOf() });
    expect(next.statusCode).toBe(200);
    expect(kinds(parse(next.body))).toEqual(['status:start', 'delta', 'done:end']);
  });
});

describe('POST /api/chat: a stream that is cut', () => {
  async function listen(app: FastifyInstance): Promise<string> {
    // port 0: the system picks a free port of its own range
    await app.listen({ port: 0, host: '127.0.0.1' });
    return `http://127.0.0.1:${(app.server.address() as AddressInfo).port}${PATH}`;
  }
  const post = (url: string, pass: string, signal?: AbortSignal) =>
    fetch(url, { method: 'POST', headers: { 'x-spot-monitor': '1', 'x-visitor-pass': pass, 'content-type': 'application/json' }, body: JSON.stringify(question()), ...(signal ? { signal } : {}) });

  it('stops the model and gives the stream back when the browser closes the connection', async () => {
    const { app, model, passOf, usage } = await setup({ steps: [{ delayMs: 60_000, text: ['never'] }, { text: ['next'] }] });
    const url = await listen(app);
    const browser = new AbortController();
    const res = await post(url, passOf(), browser.signal);
    expect(res.status).toBe(200);
    const reader = res.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe(START);
    expect(model.calls[0]?.signal.aborted).toBe(false);

    browser.abort();
    await until(() => model.calls[0]?.signal.aborted === true);
    await until(async () => (await usage()).calls === 1);
    const next = await ask(app, { pass: passOf() });
    expect(next.statusCode).toBe(200);
    expect(kinds(parse(next.body))).toEqual(['status:start', 'delta', 'done:end']);
  });
  it('begins no model call for a browser that left while its question was being admitted, and lets the visitor ask again at once', async () => {
    const table = new MemoryTableStore();
    const add = table.addToItem.bind(table);
    // the count of the day takes 150 ms to write, and the browser leaves after 50 ms
    table.addToItem = async (...args: Parameters<MemoryTableStore['addToItem']>) => {
      await new Promise((resolve) => setTimeout(resolve, 150));
      return add(...args);
    };
    const lines: string[] = [];
    const { app, model, passOf, usage } = await setup({ table, logger: { write: (line) => void lines.push(line) }, steps: [{ text: ['next'] }] });
    const url = await listen(app);
    const browser = new AbortController();
    const left = post(url, passOf(), browser.signal).then(
      () => 'answered',
      () => 'left',
    );
    setTimeout(() => browser.abort(), 50);
    expect(await left).toBe('left');
    const ended = (): string | undefined => lines.find((line) => line.includes('chat question ended'));
    await vi.waitFor(() => expect(ended()).toBeDefined(), { timeout: 3000 });

    expect(model.calls).toHaveLength(0);
    expect(JSON.parse(ended()!)).toMatchObject({ end: 'closed', calls: 0 });
    // the question was admitted, so it is counted; its place is free again
    expect(await usage()).toMatchObject({ questions: 1 });
    table.addToItem = add;
    const next = await ask(app, { pass: passOf() });
    expect(next.statusCode).toBe(200);
    expect(kinds(parse(next.body))).toEqual(['status:start', 'delta', 'done:end']);
    expect(model.calls).toHaveLength(1);
  });
  it('tells an open stream that the app restarts, and closes within a second', async () => {
    const { app, model, passOf, usage } = await setup({ steps: [{ delayMs: 60_000, text: ['never'] }] });
    const url = await listen(app);
    const res = await post(url, passOf());
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    expect(decoder.decode((await reader.read()).value)).toBe(START);

    const began = performance.now();
    const closing = app.close();
    let rest = '';
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) rest += decoder.decode(chunk.value);
    await closing;
    expect(performance.now() - began).toBeLessThan(1000);
    expect(parse(rest)).toEqual([{ event: 'error', reason: 'restarting' }]);
    expect(model.calls[0]?.signal.aborted).toBe(true);
    // the model call of the question was counted before the app said it is closed
    expect(await usage()).toMatchObject({ questions: 1, calls: 1 });
  });
});

describe('POST /api/chat: what is kept', () => {
  it('logs how a question ended and no text of the question, the answer, the pass, the cookie or the address', async () => {
    const lines: string[] = [];
    const { app, passOf, usage } = await setup({
      logger: { write: (line) => void lines.push(line) },
      steps: [{ tools: [{ name: 'get_instance', input: { type: 'TYPE-MARK-77d0' } }] }, { text: ['ANSWER-MARK-55c2'] }, { text: ['partial ANSWER-MARK-55c2'], fail: { status: 429 } }],
    });
    const pass = passOf();
    const headers = { 'x-forwarded-for': '198.51.100.77, 10.0.0.1', cookie: 'sm_visitor=COOKIE-MARK-3e1b' };
    const first = await ask(app, { pass, headers, payload: question('QUESTION-MARK-91a7') });
    expect(first.body).toContain('ANSWER-MARK-55c2');
    await until(async () => (await usage()).calls === 2);
    const second = await ask(app, { pass, headers, payload: question('QUESTION-MARK-91a7') });
    expect(kinds(parse(second.body)).at(-1)).toBe('error:model');
    await until(async () => (await usage()).calls === 3);
    await ask(app, { pass: 'p1.1.PASS-MARK-08aa.x', headers, payload: question('QUESTION-MARK-91a7') });

    const log = lines.join('');
    expect(lines.length).toBeGreaterThan(0);
    for (const secret of ['QUESTION-MARK-91a7', 'ANSWER-MARK-55c2', 'TYPE-MARK-77d0', pass, 'PASS-MARK-08aa', 'COOKIE-MARK-3e1b', '198.51.100.77', VISITOR]) expect(log, secret).not.toContain(secret);
    const ended = lines.map((line) => JSON.parse(line) as Record<string, unknown>).filter((entry) => entry['msg'] === 'chat question ended');
    expect(ended).toHaveLength(2);
    expect(ended[0]).toMatchObject({ end: 'end', calls: 2 });
    expect(ended[1]).toMatchObject({ end: 'model', calls: 1, failure: 'api:Error:429' });
    expect(typeof ended[0]?.['ms']).toBe('number');
  });
  it('reads a history as the visitor who asks: the read limit of an address holds for its questions', async () => {
    const names = Array.from({ length: 20 }, (_, i) => `m7g.s${i + 1}`);
    const spec = (type: string): InstanceSpec => ({ type, family: 'm7g', size: type.split('.')[1] ?? '', vcpu: 4, memMiB: 16_384, arch: ['arm64'], gpu: null });
    const catalog: InstanceCatalog = {
      builtAt: NOW - 3600,
      specs: Object.fromEntries(names.map((name) => [name, spec(name)])),
      regions: { [R]: { azs: { 'apne2-az1': 'ap-northeast-2a' }, offerings: Object.fromEntries(names.map((name) => [name, ['apne2-az1']])), onDemand: {} } },
    };
    const snapshot: RegionSnapshot = { region: R, builtAt: NOW - 120, pricesAt: NOW - 120, scoresAt: null, advisorAt: null, catalogAt: NOW - 3600, scoreConfigs: {}, types: [] };
    const objects = new MemoryObjectStore();
    await writeJsonGz(objects, INSTANCE_CATALOG_KEY, catalog);
    await writeJsonGz(objects, snapshotKey(R), snapshot);
    const table = new MemoryTableStore();
    await table.putDays([{ pk: priceSeriesPk(R, 'm7g.s1', 'ap-northeast-2a'), day: '2026-12-20', points: [[NOW - 7200, 0.1]] }]);

    // six histories a question: three for each of the two calls that may use tools
    const history = (n: number) => ({ name: 'get_history', input: { type: `m7g.s${n}`, region: R, metric: 'price', days: 7 } });
    const round = (from: number): FakeStep => ({ tools: [history(from), history(from + 1), history(from + 2)] });
    const steps: FakeStep[] = [round(1), round(4), { text: ['a'] }, round(7), round(10), { text: ['b'] }, round(13), round(16), { text: ['c'] }, { tools: [history(19), history(20)] }, { text: ['d'] }];
    const { app, model, passOf, usage } = await setup({ objects, table, steps });
    const viewer = { 'x-forwarded-for': '198.51.100.7, 10.0.0.1' };
    for (let i = 1; i <= 3; i++) {
      expect((await ask(app, { pass: passOf(), headers: viewer })).statusCode).toBe(200);
      await until(async () => (await usage()).calls === 3 * i);
    }
    expect((await ask(app, { pass: passOf(visitorOf(2)), headers: { 'x-forwarded-for': '203.0.113.9, 10.0.0.1' } })).statusCode).toBe(200);

    type Result = { type: string; tool_use_id: string; content: string; is_error?: boolean };
    const results = (call: number): Result[] => (model.calls[call]?.params.messages.at(-1)?.content ?? []) as unknown as Result[];
    // the calls that got results: the second and third of each question
    const seen = [1, 2, 4, 5, 7, 8].flatMap((call) => results(call).filter((block) => block.type === 'tool_result'));
    expect(seen).toHaveLength(18);
    expect(seen.slice(0, 15).every((block) => !block.is_error)).toBe(true);
    expect(seen[0]?.content).toContain('"last":0.1');
    for (const block of seen.slice(15)) {
      expect(block.is_error).toBe(true);
      expect(block.content).toContain('history-rate-limited');
    }
    // another address is not held back by the reads of the first
    const other = results(10).filter((block) => block.type === 'tool_result');
    expect(other).toHaveLength(2);
    expect(other.every((block) => !block.is_error)).toBe(true);
  });
});
