import { HttpError } from './api.js';

// The visitor cookie travels with /api/presence only. A request elsewhere that the server counts
// by visitor carries a pass instead, in the header `x-visitor-pass`: a signed value that lasts
// ten minutes and is held in memory, never in storage.

const PASS_PATH = '/api/presence/pass';
const PRESENCE_PATH = '/api/presence';
/** The header a page of another site cannot add to a request without this server's leave. */
const OWN_HEADER = 'x-spot-monitor';
/** A pass this close to its end is not used again: the request it rides on may arrive after it. */
const RENEW_BEFORE_SEC = 30;

interface Held {
  pass: string;
  /** epoch seconds, on the clock of the server */
  exp: number;
}

let held: Held | null = null;
let pending: Promise<string> | null = null;

const ask = (): Promise<Response> =>
  fetch(PASS_PATH, { method: 'POST', headers: { accept: 'application/json', [OWN_HEADER]: '1' }, credentials: 'same-origin', cache: 'no-store' });

async function bodyOf(response: Response): Promise<Record<string, unknown>> {
  try {
    const body: unknown = await response.json();
    if (body && typeof body === 'object') return body as Record<string, unknown>;
  } catch {
    // an answer that is not JSON carries neither a pass nor an error code
  }
  return {};
}

async function request(): Promise<Held> {
  let response = await ask();
  if (response.status === 401) {
    // the browser holds no visitor cookie, or the cookie has run out: a read of the count hands
    // one out, with a failed read as well
    await fetch(PRESENCE_PATH, { headers: { accept: 'application/json' }, credentials: 'same-origin', cache: 'no-store' });
    response = await ask();
  }
  const body = await bodyOf(response);
  if (!response.ok) throw new HttpError(response.status, typeof body['error'] === 'string' ? body['error'] : null);
  const { pass, exp } = body;
  if (typeof pass !== 'string' || pass === '' || typeof exp !== 'number' || !Number.isFinite(exp)) throw new HttpError(response.status, null);
  return { pass, exp };
}

/**
 * The visitor pass of this browser, asked for once and kept until 30 seconds before it runs out.
 * Calls made together share one request. Rejects with HttpError when the server refuses (a
 * browser that keeps no cookie ends here with status 401), or with the error of the network.
 */
export function getVisitorPass(): Promise<string> {
  if (held && held.exp - RENEW_BEFORE_SEC > Date.now() / 1000) return Promise.resolve(held.pass);
  pending ??= request()
    .then((next) => {
      held = next;
      return next.pass;
    })
    .finally(() => {
      pending = null;
    });
  return pending;
}

/** Forgets the pass: the server refused it (the clocks differ, or the key changed), so the next call asks for a new one. */
export function resetVisitorPass(): void {
  held = null;
}
