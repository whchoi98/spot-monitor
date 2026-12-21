import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Mod = typeof import('./visitorPass.js');
type Call = { url: string; method: string; headers: Record<string, string>; credentials: string | undefined };

const NOW_MS = 1_797_700_000_000;
const NOW = NOW_MS / 1000;
const respond = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const pass = (n: number, exp: number = NOW + 600) => respond(200, { pass: `pass-${n}`, exp });

/** A fresh copy of the module (it holds the pass in memory) over a fetch that answers in the order given. */
async function load(answers: Array<Response | Error | (() => Promise<Response>)>): Promise<{ mod: Mod; calls: Call[] }> {
  const calls: Call[] = [];
  vi.resetModules();
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), method: init?.method ?? 'GET', headers: { ...(init?.headers as Record<string, string>) }, credentials: init?.credentials });
    const next = answers.shift();
    if (next === undefined) throw new Error(`unexpected request: ${String(input)}`);
    if (next instanceof Error) throw next;
    return typeof next === 'function' ? next() : next;
  });
  return { mod: await import('./visitorPass.js'), calls };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW_MS);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('getVisitorPass', () => {
  it('asks for a pass once, as a request of this page', async () => {
    const { mod, calls } = await load([pass(1)]);
    expect(await mod.getVisitorPass()).toBe('pass-1');
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ url: '/api/presence/pass', method: 'POST', credentials: 'same-origin' });
    expect(calls[0]?.headers['x-spot-monitor']).toBe('1');
  });
  it('keeps the pass in memory until 30 seconds before it runs out', async () => {
    const { mod, calls } = await load([pass(1), pass(2, NOW + 1200)]);
    expect(await mod.getVisitorPass()).toBe('pass-1');
    expect(await mod.getVisitorPass()).toBe('pass-1');
    vi.setSystemTime(NOW_MS + 569_000);
    expect(await mod.getVisitorPass()).toBe('pass-1');
    expect(calls).toHaveLength(1);
    vi.setSystemTime(NOW_MS + 570_000);
    expect(await mod.getVisitorPass()).toBe('pass-2');
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual(['POST /api/presence/pass', 'POST /api/presence/pass']);
  });
  it('asks again after resetVisitorPass', async () => {
    const { mod, calls } = await load([pass(1), pass(2)]);
    expect(await mod.getVisitorPass()).toBe('pass-1');
    mod.resetVisitorPass();
    expect(await mod.getVisitorPass()).toBe('pass-2');
    expect(calls).toHaveLength(2);
  });
  it('sends one request for calls made together', async () => {
    const { mod, calls } = await load([pass(1)]);
    expect(await Promise.all([mod.getVisitorPass(), mod.getVisitorPass(), mod.getVisitorPass()])).toEqual(['pass-1', 'pass-1', 'pass-1']);
    expect(calls).toHaveLength(1);
  });
  it('fetches the visitor cookie with a read of the count after a 401, then asks once more', async () => {
    const { mod, calls } = await load([respond(401, { error: 'visitor' }), respond(200, { active: 0 }), pass(1)]);
    expect(await mod.getVisitorPass()).toBe('pass-1');
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual(['POST /api/presence/pass', 'GET /api/presence', 'POST /api/presence/pass']);
    expect(calls[1]?.credentials).toBe('same-origin');
    expect(calls[2]?.headers['x-spot-monitor']).toBe('1');
  });
  it('asks once more even when the read of the count fails: the cookie comes with a failed read too', async () => {
    const { mod, calls } = await load([respond(401, { error: 'visitor' }), respond(503, { error: 'presence-unavailable' }), pass(1)]);
    expect(await mod.getVisitorPass()).toBe('pass-1');
    expect(calls).toHaveLength(3);
  });
  it('fails with HttpError when the second answer is 401 as well, and asks no third time', async () => {
    const { mod, calls } = await load([respond(401, { error: 'visitor' }), respond(200, {}), respond(401, { error: 'visitor' })]);
    const api = await import('./api.js');
    const failure = await mod.getVisitorPass().catch((err: unknown) => err);
    expect(failure).toBeInstanceOf(api.HttpError);
    expect(failure).toMatchObject({ status: 401, code: 'visitor' });
    expect(calls).toHaveLength(3);
  });
  it('fails with the status of another refusal without a read of the count', async () => {
    const { mod, calls } = await load([respond(403, { error: 'cross-site' })]);
    await expect(mod.getVisitorPass()).rejects.toMatchObject({ name: 'HttpError', status: 403, code: 'cross-site' });
    expect(calls).toHaveLength(1);
  });
  it('fails on an answer that carries no pass, and keeps nothing', async () => {
    const { mod, calls } = await load([respond(200, { pass: '', exp: NOW + 600 }), respond(200, { pass: 'x' }), new Response('<html>', { status: 200 }), pass(4)]);
    for (let i = 0; i < 3; i++) await expect(mod.getVisitorPass()).rejects.toMatchObject({ name: 'HttpError', status: 200 });
    expect(await mod.getVisitorPass()).toBe('pass-4');
    expect(calls).toHaveLength(4);
  });
  it('keeps nothing after a failure: the next call asks again', async () => {
    const { mod, calls } = await load([new TypeError('network down'), pass(2)]);
    await expect(mod.getVisitorPass()).rejects.toBeInstanceOf(TypeError);
    expect(await mod.getVisitorPass()).toBe('pass-2');
    expect(calls).toHaveLength(2);
  });
});
