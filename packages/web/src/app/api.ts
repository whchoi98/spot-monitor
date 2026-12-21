/** The session is missing or has ended. The page is already on its way to the login. */
export class UnauthorizedError extends Error {
  override readonly name = 'UnauthorizedError';
  constructor() {
    super('unauthorized');
  }
}

/** The server answered with an error status; code is the `error` field of its JSON body when there is one. */
export class HttpError extends Error {
  override readonly name = 'HttpError';
  constructor(
    readonly status: number,
    readonly code: string | null,
    /** the wait a refusal names in its retry-after header, in seconds; null when it names none */
    readonly retryAfterSec: number | null = null,
  ) {
    super(code ? `HTTP ${status}: ${code}` : `HTTP ${status}`);
  }
}

/** The wait of a retry-after header in whole seconds, from 1 to 600; null when the answer names none (a date is not read). */
function retryAfterSec(response: Response): number | null {
  const text = response.headers?.get('retry-after')?.trim() ?? '';
  return /^[0-9]+$/.test(text) ? Math.min(600, Math.max(1, Number(text))) : null;
}

const LOGIN_PATH = '/auth/login';
let loginStarted = false;

async function errorCode(response: Response): Promise<string | null> {
  try {
    const body: unknown = await response.json();
    if (body && typeof body === 'object' && 'error' in body && typeof body.error === 'string') return body.error;
  } catch {
    // an error page that is not JSON carries no code
  }
  return null;
}

/**
 * GET a JSON resource of this app. A 401 sends the page to the login once per page load,
 * however many requests fail together, and every one of them rejects with UnauthorizedError.
 */
export async function getJson<T>(path: string): Promise<T> {
  const response = await fetch(path, { headers: { accept: 'application/json' }, credentials: 'same-origin' });
  if (response.status === 401) {
    if (!loginStarted) {
      loginStarted = true;
      location.assign(LOGIN_PATH);
    }
    throw new UnauthorizedError();
  }
  if (!response.ok) throw new HttpError(response.status, await errorCode(response), retryAfterSec(response));
  return (await response.json()) as T;
}

/**
 * POST a JSON body to this app and read the JSON answer. Any error status, 401 included, rejects
 * with HttpError: what a path means by its refusal is for the caller to say.
 */
export async function postJson<T>(path: string, body: unknown, headers: Record<string, string> = {}): Promise<T> {
  const response = await fetch(path, {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
    credentials: 'same-origin',
    cache: 'no-store',
  });
  if (!response.ok) throw new HttpError(response.status, await errorCode(response));
  return (await response.json()) as T;
}
