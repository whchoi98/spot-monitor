import type { ChatEvent, ChatRequest } from '@spot-monitor/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSseParser } from './chatClient.js';

type Mod = typeof import('./chatClient.js');
type Call = { url: string; method: string; headers: Record<string, string>; body: string | null; credentials: string | undefined };
type Answer = Response | Error | ((init: RequestInit | undefined) => Response);

const request: ChatRequest = { lang: 'ko', turns: [{ role: 'user', text: '서울 최저 가격' }] };
const json = (status: number, body: unknown = {}, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
const pass = (n: number) => json(200, { pass: `pass-${n}`, exp: Date.now() / 1000 + 600 });
const frame = (e: ChatEvent): string => {
  const { event, ...data } = e;
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
};
/** A body that arrives in pieces of `size` bytes; in one piece without a size. */
function bytesOf(text: string, size = 0): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(text);
  return new ReadableStream({
    start(controller) {
      if (size === 0) controller.enqueue(bytes);
      else for (let i = 0; i < bytes.length; i += size) controller.enqueue(bytes.slice(i, i + size));
      controller.close();
    },
  });
}
const sse = (text: string, size = 0) => new Response(bytesOf(text, size), { status: 200, headers: { 'content-type': 'text/event-stream; charset=utf-8' } });
const DELTA: ChatEvent = { event: 'delta', text: '가' };
const DONE: ChatEvent = { event: 'done', stop: 'end', dataAt: 1_797_811_200, calls: 2 };
const NO_PASS = { ok: false, reason: 'no-visitor', retryAfterSec: null };
const UNAVAILABLE = { ok: false, reason: 'unavailable', retryAfterSec: null };

/** A fresh copy of the client (the pass is held in memory by the module it uses) over a fetch that answers in the order given. */
async function load(answers: Answer[]): Promise<{ mod: Mod; calls: Call[] }> {
  const calls: Call[] = [];
  vi.resetModules();
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({
      url: String(input),
      method: init?.method ?? 'GET',
      headers: { ...(init?.headers as Record<string, string>) },
      body: typeof init?.body === 'string' ? init.body : null,
      credentials: init?.credentials,
    });
    const next = answers.shift();
    if (next === undefined) throw new Error(`unexpected request: ${String(input)}`);
    if (next instanceof Error) throw next;
    return typeof next === 'function' ? next(init) : next;
  });
  return { mod: await import('./chatClient.js'), calls };
}
async function ask(mod: Mod, signal: AbortSignal = new AbortController().signal) {
  const events: ChatEvent[] = [];
  const result = await mod.askChat(request, { signal, onEvent: (e) => events.push(e) });
  return { events, result };
}
const order = (calls: Call[]): string[] => calls.map((c) => `${c.method} ${c.url}`);

afterEach(() => vi.unstubAllGlobals());

describe('createSseParser', () => {
  const read = (chunks: string[]): ChatEvent[] => {
    const events: ChatEvent[] = [];
    const parser = createSseParser((e) => events.push(e));
    for (const chunk of chunks) parser.push(chunk);
    return events;
  };
  it('reads an event that arrives in pieces of three bytes, also when a piece ends inside a character', () => {
    const bytes = new TextEncoder().encode(frame(DELTA));
    const decoder = new TextDecoder();
    const chunks: string[] = [];
    for (let i = 0; i < bytes.length; i += 3) chunks.push(decoder.decode(bytes.slice(i, i + 3), { stream: true }));
    expect(chunks.length).toBeGreaterThan(5);
    expect(read(chunks)).toEqual([DELTA]);
  });
  it('reads the same events however the text is cut', () => {
    const text = frame({ event: 'status', phase: 'start' }) + ': hb\n\n' + frame({ event: 'status', phase: 'tool', tool: 'search_instances' }) + frame({ event: 'delta', text: 'a\nb' }) + frame(DONE);
    const whole = read([text]);
    expect(whole.map((e) => e.event)).toEqual(['status', 'status', 'delta', 'done']);
    expect(whole[2]).toEqual({ event: 'delta', text: 'a\nb' });
    expect(read([...text])).toEqual(whole);
    expect(read([text.slice(0, 31), text.slice(31, 32), text.slice(32)])).toEqual(whole);
  });
  it('gives nothing for a comment line', () => {
    expect(read([': hb\n\n', ': hb\n\n'])).toEqual([]);
  });
  it('skips an event it does not know, a data line that is not JSON and an event with the wrong fields', () => {
    const odd = [
      'event: usage\ndata: {"tokens":1}\n\n',
      'event: delta\ndata: {"text":\n\n',
      'event: delta\ndata: {"text":7}\n\n',
      'event: delta\ndata: "text"\n\n',
      'event: status\ndata: {"phase":"thinking"}\n\n',
      'event: status\ndata: {"phase":"tool","tool":"drop_table"}\n\n',
      'event: done\ndata: {"stop":"later","dataAt":null,"calls":1}\n\n',
      'event: done\ndata: {"stop":"end","dataAt":"now","calls":1}\n\n',
      'event: error\ndata: {"reason":"because"}\n\n',
      'event: ref\ndata: {"ref":{"kind":"page","url":"https://example.com"}}\n\n',
      'data: {"text":"no name"}\n\n',
      'event: delta\n\n',
    ];
    expect(read([odd.join('') + frame(DELTA)])).toEqual([DELTA]);
  });
  it('reads lines that end with a carriage return and a data line without a space', () => {
    const text = 'event: delta\r\ndata:{"text":"x"}\r\n\r\nevent: delta\r\ndata: {"text":"y"}\r\n\r\n';
    const events = [{ event: 'delta', text: 'x' }, { event: 'delta', text: 'y' }];
    expect(read([text])).toEqual(events);
    // a piece can end between the carriage return and its line feed
    expect(read([...text])).toEqual(events);
  });
  it('keeps no event twice and nothing of a finished event', () => {
    const events: ChatEvent[] = [];
    const parser = createSseParser((e) => events.push(e));
    parser.push(frame(DELTA));
    parser.push(frame(DELTA));
    parser.push('');
    expect(events).toHaveLength(2);
  });
});

describe('askChat', () => {
  it('fetches a pass, then sends the question with it as a request of this page', async () => {
    const { mod, calls } = await load([pass(1), sse(frame({ event: 'status', phase: 'start' }) + frame(DELTA) + frame(DONE))]);
    const { events, result } = await ask(mod);
    expect(result).toEqual({ ok: true });
    expect(events).toEqual([{ event: 'status', phase: 'start' }, DELTA, DONE]);
    expect(order(calls)).toEqual(['POST /api/presence/pass', 'POST /api/chat']);
    const chat = calls[1];
    expect(chat?.headers['x-visitor-pass']).toBe('pass-1');
    expect(chat?.headers['x-spot-monitor']).toBe('1');
    expect(chat?.headers['content-type']).toBe('application/json');
    expect(chat?.credentials).toBe('same-origin');
    expect(JSON.parse(chat?.body ?? '')).toEqual(request);
  });
  it('reads an answer that arrives three bytes at a time', async () => {
    const { mod } = await load([pass(1), sse(frame({ event: 'delta', text: '서울의 ' }) + ': hb\n\n' + frame({ event: 'delta', text: '최저 가격' }) + frame(DONE), 3)]);
    const { events, result } = await ask(mod);
    expect(result).toEqual({ ok: true });
    expect(events).toEqual([{ event: 'delta', text: '서울의 ' }, { event: 'delta', text: '최저 가격' }, DONE]);
  });
  it('uses the pass it holds for the next question', async () => {
    const { mod, calls } = await load([pass(1), sse(frame(DONE)), sse(frame(DONE))]);
    await ask(mod);
    await ask(mod);
    expect(order(calls)).toEqual(['POST /api/presence/pass', 'POST /api/chat', 'POST /api/chat']);
    expect(calls[2]?.headers['x-visitor-pass']).toBe('pass-1');
  });
  it('fetches a new pass and sends the question once more when the server refuses the pass', async () => {
    const { mod, calls } = await load([pass(1), json(401, { error: 'no-visitor' }), pass(2), sse(frame(DELTA) + frame(DONE))]);
    const { events, result } = await ask(mod);
    expect(result).toEqual({ ok: true });
    expect(events).toEqual([DELTA, DONE]);
    expect(order(calls)).toEqual(['POST /api/presence/pass', 'POST /api/chat', 'POST /api/presence/pass', 'POST /api/chat']);
    expect(calls[3]?.headers['x-visitor-pass']).toBe('pass-2');
  });
  it('gives up after the second refusal of a pass', async () => {
    const { mod, calls } = await load([pass(1), json(401, { error: 'no-visitor' }), pass(2), json(401, { error: 'no-visitor' })]);
    const { events, result } = await ask(mod);
    expect(result).toEqual(NO_PASS);
    expect(events).toEqual([]);
    expect(calls).toHaveLength(4);
  });
  it('does not ask the chat when the browser gets no pass', async () => {
    // a browser that keeps no cookie: the pass is refused, the read of the count hands out a cookie it does not keep, the pass is refused again
    const { mod, calls } = await load([json(401, { error: 'visitor' }), json(200, {}), json(401, { error: 'visitor' })]);
    expect((await ask(mod)).result).toEqual(NO_PASS);
    expect(order(calls)).toEqual(['POST /api/presence/pass', 'GET /api/presence', 'POST /api/presence/pass']);
  });
  it('says unavailable, not no-visitor, when the pass fails for another reason', async () => {
    const offline = await load([new TypeError('Failed to fetch')]);
    expect((await ask(offline.mod)).result).toEqual(UNAVAILABLE);
    expect(offline.calls).toHaveLength(1);
    const broken = await load([json(500, { error: 'internal' })]);
    expect((await ask(broken.mod)).result).toEqual(UNAVAILABLE);
    const limited = await load([json(429, { error: 'rate-limited' })]);
    expect((await ask(limited.mod)).result).toEqual({ ok: false, reason: 'rate-limited', retryAfterSec: null });
    expect(limited.calls).toHaveLength(1);
  });
  it('reads why a question was refused and how long to wait', async () => {
    const cases: Array<[Response, string, number | null]> = [
      [json(429, { error: 'rate-limited' }, { 'retry-after': '37' }), 'rate-limited', 37],
      [json(429, { error: 'daily-limit' }, { 'retry-after': '3600' }), 'daily-limit', 3600],
      [json(429, { error: 'busy' }, { 'retry-after': '5' }), 'busy', 5],
      [json(503, { error: 'unavailable' }, { 'retry-after': '30' }), 'unavailable', 30],
      [json(503, { error: 'chat-off' }), 'chat-off', null],
      [json(400, { error: 'bad-request' }), 'bad-request', null],
      [json(413, { error: 'bad-request' }), 'bad-request', null],
      [json(403, { error: 'cross-site' }), 'unavailable', null],
      [json(500, { error: 'internal' }), 'unavailable', null],
      [json(401, { error: 'unauthorized' }), 'unavailable', null],
      [new Response('Too Many Requests', { status: 429, headers: { 'retry-after': 'soon' } }), 'rate-limited', null],
      [new Response('<html>', { status: 502 }), 'unavailable', null],
      // a reason of the stream is not taken from a refusal
      [json(500, { error: 'refused' }), 'unavailable', null],
    ];
    for (const [response, reason, retryAfterSec] of cases) {
      const { mod, calls } = await load([pass(1), response]);
      const { events, result } = await ask(mod);
      expect(result, `${response.status} ${reason}`).toEqual({ ok: false, reason, retryAfterSec });
      expect(events).toEqual([]);
      expect(calls).toHaveLength(2);
    }
  });
  it('ends with the reason of an error event and does not hand the event on', async () => {
    const { mod } = await load([pass(1), sse(frame({ event: 'status', phase: 'start' }) + frame(DELTA) + frame({ event: 'error', reason: 'refused' }) + frame(DELTA))]);
    const { events, result } = await ask(mod);
    expect(result).toEqual({ ok: false, reason: 'refused', retryAfterSec: null });
    expect(events).toEqual([{ event: 'status', phase: 'start' }, DELTA]);
  });
  it('hands on nothing after the event that ends the answer', async () => {
    const { mod } = await load([pass(1), sse(frame(DELTA) + frame(DONE) + frame(DELTA) + frame({ event: 'error', reason: 'model' }))]);
    const { events, result } = await ask(mod);
    expect(result).toEqual({ ok: true });
    expect(events).toEqual([DELTA, DONE]);
  });
  it('says unavailable when the stream ends without an end event', async () => {
    const { mod } = await load([pass(1), sse(frame({ event: 'status', phase: 'start' }) + frame(DELTA))]);
    const { events, result } = await ask(mod);
    expect(result).toEqual(UNAVAILABLE);
    expect(events).toEqual([{ event: 'status', phase: 'start' }, DELTA]);
  });
  it('says unavailable for an answer that is not an event stream', async () => {
    const { mod } = await load([pass(1), new Response('<!doctype html>', { status: 200, headers: { 'content-type': 'text/html' } })]);
    expect(await ask(mod)).toEqual({ events: [], result: UNAVAILABLE });
    // also when its text would read as events: only a stream of this route is an answer
    const page = await load([pass(1), new Response(frame(DELTA) + frame(DONE), { status: 200, headers: { 'content-type': 'text/plain' } })]);
    expect(await ask(page.mod)).toEqual({ events: [], result: UNAVAILABLE });
    const empty = await load([pass(1), new Response(null, { status: 200, headers: { 'content-type': 'text/event-stream' } })]);
    expect((await ask(empty.mod)).result).toEqual(UNAVAILABLE);
  });
  it('says unavailable when the network fails', async () => {
    const { mod } = await load([pass(1), new TypeError('Failed to fetch')]);
    expect(await ask(mod)).toEqual({ events: [], result: UNAVAILABLE });
  });
  it('stops handing on events once the question is stopped, and does not throw', async () => {
    const stop = new AbortController();
    // a stream that stays open, as an answer in the making does, and fails when the request is aborted
    const open = (init: RequestInit | undefined): Response =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(frame(DELTA) + frame({ event: 'delta', text: '나' })));
            init?.signal?.addEventListener('abort', () => controller.error(new DOMException('The operation was aborted.', 'AbortError')));
          },
        }),
        { status: 200, headers: { 'content-type': 'text/event-stream' } },
      );
    const { mod } = await load([pass(1), open]);
    const events: ChatEvent[] = [];
    const result = await mod.askChat(request, {
      signal: stop.signal,
      onEvent: (e) => {
        events.push(e);
        stop.abort();
      },
    });
    expect(events).toEqual([DELTA]);
    expect(result.ok).toBe(false);
  });
  it('does not send a question that was stopped while the pass was fetched', async () => {
    const stop = new AbortController();
    const { mod, calls } = await load([
      () => {
        stop.abort();
        return pass(1);
      },
    ]);
    const { events, result } = await ask(mod, stop.signal);
    expect(result.ok).toBe(false);
    expect(events).toEqual([]);
    expect(order(calls)).toEqual(['POST /api/presence/pass']);
  });
  it('sends the question through the fetch it is given', async () => {
    const { mod, calls } = await load([pass(1)]);
    const sent: string[] = [];
    const result = await mod.askChat(request, {
      signal: new AbortController().signal,
      onEvent: () => undefined,
      fetchImpl: async (input) => {
        sent.push(String(input));
        return sse(frame(DONE));
      },
    });
    expect(result).toEqual({ ok: true });
    expect(sent).toEqual(['/api/chat']);
    expect(order(calls)).toEqual(['POST /api/presence/pass']);
  });
});
