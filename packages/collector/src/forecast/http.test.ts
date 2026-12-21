import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { PATH_STEPS } from '@spot-monitor/shared';
import type { EngineSeries } from './engine.js';
import { makeHttpEngine, parseResponse, requestBody } from './http.js';

const CONTRACT = fileURLToPath(new URL('../../../../serving/chronos/contract/', import.meta.url));
const contract = (name: string): any => JSON.parse(readFileSync(`${CONTRACT}${name}`, 'utf8'));

const contractSeries = (): EngineSeries[] =>
  (contract('predict-request.json').inputs as Array<{ target: number[]; item_id: string; start: string }>).map((i) => ({
    id: i.item_id, start: Date.parse(i.start) / 1000, values: i.target,
  }));

describe('requestBody', () => {
  it('writes the request of the contract file', () => {
    expect(requestBody(contractSeries(), 256)).toEqual(contract('predict-request.json'));
  });
  it('writes the start as an ISO 8601 time and the three parts of an input', () => {
    const body = requestBody([{ id: 'a', start: 1_800_000_000, values: [1, 2, 3, 4, 5] }], 64) as any;
    expect(body.inputs).toEqual([{ target: [1, 2, 3, 4, 5], item_id: 'a', start: '2027-01-15T08:00:00.000Z' }]);
    expect(body.parameters).toEqual({ prediction_length: 168, freq: '1h', quantile_levels: [0.1, 0.5, 0.9], batch_size: 64 });
  });
});

/** An answer whose value at step s (1 to 168) is base + s for the median, 1 less and 1 more for the others. */
function answerFor(ids: string[], base = 100): any {
  const steps = Array.from({ length: 168 }, (_, i) => i + 1);
  return {
    model: 'chronos-3-base@b65dbfd2',
    predictions: ids.map((id) => ({
      item_id: id,
      quantiles: { '0.1': steps.map((s) => base + s - 1), '0.5': steps.map((s) => base + s), '0.9': steps.map((s) => base + s + 1) },
    })),
  };
}
const three: EngineSeries[] = ['a', 'b', 'c'].map((id) => ({ id, start: 1_800_000_000, values: [1, 2, 3, 4, 5] }));

describe('parseResponse', () => {
  it('reads nine rows per series from the answer of the contract file', () => {
    const rows = parseResponse(contract('predict-response.json'), contractSeries());
    expect([...rows.keys()]).toEqual(contractSeries().map((s) => s.id));
    for (const q of rows.values()) expect(q).toHaveLength(9);
    expect(rows.get('p|ap-northeast-2|g6.xlarge|ap-northeast-2a')?.[2]).toEqual([0.2375, 0.25, 0.27]);
    expect(rows.get('s|ap-northeast-2|g6.xlarge')?.[8]).toEqual([7.6, 8, 8.64]);
  });
  it('takes the stored steps, so the third row is the 24th step', () => {
    const q = parseResponse(answerFor(['a']), three).get('a') as number[][];
    expect(q.map((row) => row[1])).toEqual(PATH_STEPS.map((s) => 100 + s));
    expect(q[2]).toEqual([123, 124, 125]);
    expect(q[8]).toEqual([267, 268, 269]);
  });
  it('leaves out an array of the wrong length, a value that is not a number and a series that was not sent', () => {
    const answer = answerFor(['a', 'b', 'c', 'zz']);
    answer.predictions[0].quantiles['0.5'] = answer.predictions[0].quantiles['0.5'].slice(1);
    answer.predictions[1].quantiles['0.9'][30] = 'x';
    expect([...parseResponse(answer, three).keys()]).toEqual(['c']);
    const nan = answerFor(['a', 'b']);
    nan.predictions[0].quantiles['0.1'][3] = null;
    delete nan.predictions[1].quantiles['0.9'];
    expect(parseResponse(nan, three).size).toBe(0);
  });
  it('throws for an answer that is not the JSON of the contract', () => {
    expect(() => parseResponse('<html>', three)).toThrow();
    expect(() => parseResponse(null, three)).toThrow();
    expect(() => parseResponse({ model: 'm' }, three)).toThrow();
    expect(() => parseResponse({ predictions: {} }, three)).toThrow();
  });
});

const URL_ = 'http://spot-monitor-chronos.spot-monitor.svc:8080';
type Reply = { status: number; body?: unknown } | 'down' | 'timeout';

/** A fetch that answers from a list (or a function) and records what was asked. */
function fakeFetch(reply: (url: string, body: any, n: number) => Reply) {
  const calls: Array<{ url: string; method: string; body: any; headers: Record<string, string> }> = [];
  const fetchFn = (async (input: any, init?: any) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(init.body) : null;
    calls.push({ url, method: init?.method ?? 'GET', body, headers: { ...(init?.headers ?? {}) } });
    const r = reply(url, body, calls.length);
    if (r === 'down') throw new TypeError('fetch failed');
    if (r === 'timeout') throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    const text = typeof r.body === 'string' ? r.body : JSON.stringify(r.body ?? {});
    return new Response(text, { status: r.status, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
  return { fetchFn, calls };
}
function sleeper() {
  const waits: number[] = [];
  return { waits, sleep: async (ms: number) => void waits.push(ms) };
}

describe('makeHttpEngine start', () => {
  it('returns the model the server names', async () => {
    const { fetchFn, calls } = fakeFetch(() => ({ status: 200, body: { model: 'chronos-3-base@b65dbfd2', device: 'cuda' } }));
    const { sleep, waits } = sleeper();
    expect(await makeHttpEngine({ url: URL_, fetch: fetchFn, sleep }).start()).toEqual({ model: 'chronos-3-base@b65dbfd2' });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ url: `${URL_}/readyz`, method: 'GET' });
    expect(waits).toEqual([]);
  });
  it('asks again every 10 seconds while the server is not ready or not there', async () => {
    const replies: Reply[] = [{ status: 503, body: { error: { code: 'not-ready' } } }, 'down', { status: 200, body: { model: 'm@1' } }];
    const { fetchFn, calls } = fakeFetch((_u, _b, n) => replies[n - 1] as Reply);
    const { sleep, waits } = sleeper();
    expect(await makeHttpEngine({ url: URL_, fetch: fetchFn, sleep }).start()).toEqual({ model: 'm@1' });
    expect(calls).toHaveLength(3);
    expect(waits).toEqual([10_000, 10_000]);
  });
  it('gives up after 600 seconds', async () => {
    const { fetchFn, calls } = fakeFetch(() => ({ status: 503 }));
    const { sleep, waits } = sleeper();
    await expect(makeHttpEngine({ url: URL_, fetch: fetchFn, sleep }).start()).rejects.toMatchObject({ name: 'EngineError', kind: 'unavailable' });
    expect(waits.reduce((a, b) => a + b, 0)).toBe(600_000);
    expect(calls).toHaveLength(61);
  });
  it('waits as long as it is told', async () => {
    const { fetchFn } = fakeFetch(() => 'down');
    const { sleep, waits } = sleeper();
    await expect(makeHttpEngine({ url: URL_, fetch: fetchFn, sleep, readyWaitMs: 30_000 }).start()).rejects.toMatchObject({ kind: 'unavailable' });
    expect(waits).toEqual([10_000, 10_000, 10_000]);
  });
  it('fails at once on a ready answer without a model', async () => {
    const { fetchFn } = fakeFetch(() => ({ status: 200, body: { device: 'cuda' } }));
    const { sleep, waits } = sleeper();
    await expect(makeHttpEngine({ url: URL_, fetch: fetchFn, sleep }).start()).rejects.toMatchObject({ kind: 'failed' });
    expect(waits).toEqual([]);
  });
});

const eight: EngineSeries[] = Array.from({ length: 8 }, (_, i) => ({ id: `s${i}`, start: 1_800_000_000, values: [1, 2, 3, 4, 5] }));
const idsOf = (body: any): string[] => body.inputs.map((i: any) => i.item_id);

describe('makeHttpEngine predict', () => {
  it('posts the request of the contract to /predict and reads the rows', async () => {
    const { fetchFn, calls } = fakeFetch((_u, body) => ({ status: 200, body: answerFor(idsOf(body)) }));
    const rows = await makeHttpEngine({ url: `${URL_}/`, fetch: fetchFn, sleep: sleeper().sleep }).predict(three);
    expect([...rows.keys()]).toEqual(['a', 'b', 'c']);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`${URL_}/predict`);
    expect(calls[0]?.method).toBe('POST');
    expect(calls[0]?.headers['content-type']).toBe('application/json');
    expect(calls[0]?.body).toEqual(requestBody(three, 256));
  });
  it('sends nothing for no series', async () => {
    const { fetchFn, calls } = fakeFetch(() => ({ status: 200, body: answerFor([]) }));
    expect((await makeHttpEngine({ url: URL_, fetch: fetchFn }).predict([])).size).toBe(0);
    expect(calls).toEqual([]);
  });
  it.each([
    ['a connection failure', 'down' as Reply, 'unavailable'],
    ['a timeout', 'timeout' as Reply, 'failed'],
    ['503', { status: 503 } as Reply, 'unavailable'],
    ['500', { status: 500, body: { error: { code: 'failed' } } } as Reply, 'failed'],
    ['an answer that is not JSON', { status: 200, body: '<html>' } as Reply, 'failed'],
  ])('sends again after 1, 4 and 16 seconds on %s and then gives up', async (_name, reply, kind) => {
    const { fetchFn, calls } = fakeFetch(() => reply);
    const { sleep, waits } = sleeper();
    await expect(makeHttpEngine({ url: URL_, fetch: fetchFn, sleep }).predict(three)).rejects.toMatchObject({ name: 'EngineError', kind });
    expect(calls).toHaveLength(4);
    expect(waits).toEqual([1000, 4000, 16_000]);
  });
  it('goes on when a later try answers', async () => {
    const { fetchFn, calls } = fakeFetch((_u, body, n) => (n < 3 ? { status: 503 } : { status: 200, body: answerFor(idsOf(body)) }));
    const { sleep, waits } = sleeper();
    expect((await makeHttpEngine({ url: URL_, fetch: fetchFn, sleep }).predict(three)).size).toBe(3);
    expect(calls).toHaveLength(3);
    expect(waits).toEqual([1000, 4000]);
  });
  it.each([400, 413])('halves a batch the server refuses with %i, without sending it again', async (status) => {
    const { fetchFn, calls } = fakeFetch((_u, body) => (idsOf(body).includes('s5') ? { status, body: { error: { code: 'invalid', item_id: 's5' } } } : { status: 200, body: answerFor(idsOf(body)) }));
    const { sleep, waits } = sleeper();
    const rows = await makeHttpEngine({ url: URL_, fetch: fetchFn, sleep }).predict(eight);
    // 1 + 2 + 2 + 2 requests: the batch, its halves, the halves of the refused half, and the two series of the refused pair
    expect(calls.map((c) => idsOf(c.body).length).sort((a, b) => b - a)).toEqual([8, 4, 4, 2, 2, 1, 1]);
    expect([...rows.keys()].sort()).toEqual(['s0', 's1', 's2', 's3', 's4', 's6', 's7']);
    expect(waits).toEqual([]);
  });
  it('gives no rows for one series the server refuses', async () => {
    const { fetchFn, calls } = fakeFetch(() => ({ status: 400, body: { error: { code: 'invalid' } } }));
    expect((await makeHttpEngine({ url: URL_, fetch: fetchFn, sleep: sleeper().sleep }).predict(eight.slice(0, 1))).size).toBe(0);
    expect(calls).toHaveLength(1);
  });
  it('does not send again after another refusal', async () => {
    const { fetchFn, calls } = fakeFetch(() => ({ status: 404 }));
    const { sleep, waits } = sleeper();
    await expect(makeHttpEngine({ url: URL_, fetch: fetchFn, sleep }).predict(three)).rejects.toMatchObject({ kind: 'failed' });
    expect(calls).toHaveLength(1);
    expect(waits).toEqual([]);
  });
  it('asks only the two paths of its own address and follows no redirect', async () => {
    const seen: any[] = [];
    const fetchFn = (async (input: any, init?: any) => {
      seen.push({ url: String(input), redirect: init?.redirect, signal: init?.signal });
      return new Response(JSON.stringify(String(input).endsWith('/readyz') ? { model: 'm@1' } : answerFor(['a', 'b', 'c'])), { status: 200 });
    }) as unknown as typeof fetch;
    const engine = makeHttpEngine({ url: URL_, fetch: fetchFn });
    await engine.start();
    await engine.predict(three);
    expect(seen.map((s) => s.url)).toEqual([`${URL_}/readyz`, `${URL_}/predict`]);
    expect(seen.every((s) => s.redirect === 'error' && s.signal instanceof AbortSignal)).toBe(true);
  });
  it('sends the batch size it was given', async () => {
    const { fetchFn, calls } = fakeFetch((_u, body) => ({ status: 200, body: answerFor(idsOf(body)) }));
    await makeHttpEngine({ url: URL_, fetch: fetchFn, batchSize: 128 }).predict(three);
    expect(calls[0]?.body.parameters.batch_size).toBe(128);
  });
});
