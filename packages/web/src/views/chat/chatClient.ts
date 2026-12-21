import { TOOL_NAMES, type ChatErrorReason, type ChatEvent, type ChatRequest, type ToolName } from '@spot-monitor/shared';
import { HttpError } from '../../app/api.js';
import { getVisitorPass, resetVisitorPass } from '../../app/visitorPass.js';
import { isChatRef } from './chatRefs.js';

// The browser's side of POST /api/chat: one request, answered as server-sent events. EventSource
// cannot send a body or a header, so the stream is read from fetch.

const CHAT_PATH = '/api/chat';
/** The header a page of another site cannot add to a request without this server's leave. */
const OWN_HEADER = 'x-spot-monitor';
const PASS_HEADER = 'x-visitor-pass';
/** Text without an event end that is longer than any event: the stream is not one of this app's. */
const MAX_PENDING = 65_536;

const PHASES = ['start', 'tool', 'answer'] as const;
/** the reasons a refusal before the stream can have */
const REFUSALS: readonly ChatErrorReason[] = ['rate-limited', 'daily-limit', 'busy', 'no-visitor', 'bad-request', 'chat-off', 'unavailable'];
const REASONS: readonly ChatErrorReason[] = [...REFUSALS, 'refused', 'model', 'timeout', 'restarting'];

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const oneOf = <T extends string>(list: readonly T[], value: unknown): value is T => typeof value === 'string' && (list as readonly string[]).includes(value);

/** The event a name and its data make, with the fields of that event only; null for anything else. */
function eventOf(name: string, data: unknown): ChatEvent | null {
  if (!isObject(data)) return null;
  switch (name) {
    case 'status': {
      const { phase, tool } = data;
      if (!oneOf(PHASES, phase) || (tool !== undefined && !oneOf<ToolName>(TOOL_NAMES, tool))) return null;
      return tool === undefined ? { event: 'status', phase } : { event: 'status', phase, tool };
    }
    case 'delta':
      return typeof data['text'] === 'string' ? { event: 'delta', text: data['text'] } : null;
    case 'ref':
      return isChatRef(data['ref']) ? { event: 'ref', ref: data['ref'] } : null;
    case 'done': {
      const { stop, dataAt, calls } = data;
      if ((stop !== 'end' && stop !== 'max_tokens') || typeof calls !== 'number') return null;
      if (dataAt !== null && (typeof dataAt !== 'number' || !Number.isFinite(dataAt))) return null;
      return { event: 'done', stop, dataAt, calls };
    }
    case 'error':
      return oneOf(REASONS, data['reason']) ? { event: 'error', reason: data['reason'] } : null;
    default:
      return null;
  }
}

/**
 * Reads server-sent events from text that arrives in pieces, cut anywhere. A comment line, an
 * event with a name this app does not have, data that is not JSON and an event with the wrong
 * fields are skipped.
 */
export function createSseParser(onEvent: (e: ChatEvent) => void): { push(chunk: string): void } {
  let pending = '';
  /** a carriage return at the end of a piece: its line feed may be the start of the next */
  let held = '';

  function read(block: string): void {
    let name: string | null = null;
    const data: string[] = [];
    for (const line of block.split('\n')) {
      if (line === '' || line.startsWith(':')) continue;
      const colon = line.indexOf(':');
      const field = colon < 0 ? line : line.slice(0, colon);
      const rest = colon < 0 ? '' : line.slice(colon + 1);
      const value = rest.startsWith(' ') ? rest.slice(1) : rest;
      if (field === 'event') name = value;
      else if (field === 'data') data.push(value);
    }
    if (name === null || data.length === 0) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(data.join('\n'));
    } catch {
      return;
    }
    const event = eventOf(name, parsed);
    if (event) onEvent(event);
  }

  return {
    push(chunk) {
      let text = held + chunk;
      held = '';
      if (text.endsWith('\r')) {
        held = '\r';
        text = text.slice(0, -1);
      }
      pending += text.replace(/\r\n?/g, '\n');
      for (let end = pending.indexOf('\n\n'); end >= 0; end = pending.indexOf('\n\n')) {
        const block = pending.slice(0, end);
        pending = pending.slice(end + 2);
        read(block);
      }
      if (pending.length > MAX_PENDING) pending = '';
    },
  };
}

export type AskResult = { ok: true } | { ok: false; reason: ChatErrorReason; retryAfterSec: number | null };

const failed = (reason: ChatErrorReason, retryAfterSec: number | null = null): AskResult => ({ ok: false, reason, retryAfterSec });

/** Why the server refused before it wrote the stream: the `error` field of its JSON, or what the status says. */
async function refusalOf(response: Response): Promise<{ reason: ChatErrorReason; retryAfterSec: number | null }> {
  let code: unknown = null;
  try {
    const body: unknown = await response.json();
    if (isObject(body)) code = body['error'];
  } catch {
    // an answer that is not JSON (a proxy's error page) carries no reason
  }
  const wait = response.headers.get('retry-after') ?? '';
  const retryAfterSec = /^\d{1,6}$/.test(wait) ? Number(wait) : null;
  if (oneOf(REFUSALS, code)) return { reason: code, retryAfterSec };
  return { reason: response.status === 429 ? 'rate-limited' : 'unavailable', retryAfterSec };
}

/**
 * Asks one question and hands on the events of its answer as they arrive: `status`, `delta`,
 * `ref` and, last, `done`. Resolves `{ ok: true }` after `done`; otherwise with the reason: of a
 * refusal before the stream (with the seconds to wait when the server named them), of an `error`
 * event (which is not handed on), or `unavailable` when the network failed, the stream ended
 * without an end or the question was stopped through `signal`. Never rejects, and calls `onEvent`
 * no more once `signal` is aborted.
 *
 * The request carries the visitor pass. When the server refuses the pass, a new one is fetched
 * and the question is sent once more; a browser that gets no pass ends with `no-visitor` without
 * a request to the chat.
 */
export async function askChat(request: ChatRequest, o: { signal: AbortSignal; onEvent(e: ChatEvent): void; fetchImpl?: typeof fetch }): Promise<AskResult> {
  const send = async (): Promise<Response | AskResult> => {
    let pass: string;
    try {
      pass = await getVisitorPass();
    } catch (err) {
      if (err instanceof HttpError && err.status === 401) return failed('no-visitor');
      return failed(err instanceof HttpError && err.status === 429 ? 'rate-limited' : 'unavailable');
    }
    if (o.signal.aborted) return failed('unavailable');
    return (o.fetchImpl ?? fetch)(CHAT_PATH, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'text/event-stream', [OWN_HEADER]: '1', [PASS_HEADER]: pass },
      body: JSON.stringify(request),
      credentials: 'same-origin',
      cache: 'no-store',
      signal: o.signal,
    });
  };

  try {
    let response = await send();
    if (!(response instanceof Response)) return response;
    if (response.status === 401) {
      const refusal = await refusalOf(response);
      if (refusal.reason !== 'no-visitor') return failed(refusal.reason, refusal.retryAfterSec);
      // the server did not take the pass (its clock or its key differs): once with a new one
      resetVisitorPass();
      response = await send();
      if (!(response instanceof Response)) return response;
    }
    if (!response.ok) {
      const refusal = await refusalOf(response);
      return failed(refusal.reason, refusal.retryAfterSec);
    }
    if (!(response.headers.get('content-type') ?? '').startsWith('text/event-stream') || !response.body) return failed('unavailable');

    const state: { end: AskResult | null } = { end: null };
    const parser = createSseParser((e) => {
      if (state.end !== null || o.signal.aborted) return;
      if (e.event === 'error') {
        state.end = failed(e.reason);
        return;
      }
      if (e.event === 'done') state.end = { ok: true };
      o.onEvent(e);
    });
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    try {
      while (state.end === null) {
        const { done, value } = await reader.read();
        if (done) break;
        parser.push(decoder.decode(value, { stream: true }));
      }
    } finally {
      reader.cancel().catch(() => undefined);
    }
    return state.end ?? failed('unavailable');
  } catch {
    return failed('unavailable');
  }
}
