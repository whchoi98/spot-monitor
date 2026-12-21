import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Api = typeof import('./api.js');
const assign = vi.fn();
const respond = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

async function load(fetchImpl: typeof fetch): Promise<Api> {
  vi.resetModules();
  vi.stubGlobal('fetch', fetchImpl);
  return import('./api.js');
}

beforeEach(() => {
  assign.mockReset();
  vi.stubGlobal('location', { assign, pathname: '/', search: '' });
});
afterEach(() => vi.unstubAllGlobals());

describe('getJson', () => {
  it('returns the JSON body of a successful answer', async () => {
    let asked = '';
    const api = await load(async (input) => ((asked = String(input)), respond(200, { ok: true })));
    expect(await api.getJson('/api/status')).toEqual({ ok: true });
    expect(asked).toBe('/api/status');
  });
  it('goes to the login once for three unauthorized answers and fails each call', async () => {
    const api = await load(async () => respond(401, { error: 'unauthorized' }));
    for (let i = 0; i < 3; i++) await expect(api.getJson('/api/me')).rejects.toBeInstanceOf(api.UnauthorizedError);
    expect(assign).toHaveBeenCalledTimes(1);
    expect(assign).toHaveBeenCalledWith('/auth/login');
  });
  it('fails with the status and the error code of another answer', async () => {
    const api = await load(async () => respond(503, { error: 'snapshot-not-ready' }));
    await expect(api.getJson('/api/snapshot/us-east-1')).rejects.toMatchObject({ name: 'HttpError', status: 503, code: 'snapshot-not-ready' });
    expect(assign).not.toHaveBeenCalled();
  });
  it('fails with the status when the error body is not JSON', async () => {
    const api = await load(async () => new Response('<html>', { status: 502 }));
    await expect(api.getJson('/api/status')).rejects.toMatchObject({ status: 502, code: null });
  });
});

describe('postJson', () => {
  it('sends the body as JSON with the given headers and returns the JSON answer', async () => {
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
    const api = await load(async (input, init) => (calls.push({ url: String(input), init }), respond(200, { made: true })));
    expect(await api.postJson('/api/forecast/explain', { type: 'g6.xlarge', region: 'us-east-1' }, { 'x-visitor-pass': 'p1' })).toEqual({ made: true });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('/api/forecast/explain');
    expect(calls[0]?.init).toMatchObject({ method: 'POST', body: '{"type":"g6.xlarge","region":"us-east-1"}', credentials: 'same-origin' });
    const headers = new Headers(calls[0]?.init?.headers);
    expect([headers.get('content-type'), headers.get('accept'), headers.get('x-visitor-pass')]).toEqual(['application/json', 'application/json', 'p1']);
  });
  it('fails with the status and the error code, and leaves the page where it is for 401', async () => {
    const api = await load(async () => respond(401, { error: 'pass' }));
    await expect(api.postJson('/api/forecast/explain', {})).rejects.toMatchObject({ name: 'HttpError', status: 401, code: 'pass' });
    expect(assign).not.toHaveBeenCalled();
    const down = await load(async () => new Response('<html>', { status: 502 }));
    await expect(down.postJson('/api/forecast/explain', {})).rejects.toMatchObject({ status: 502, code: null });
  });
});

describe('getJson on a refusal that names a wait', () => {
  afterEach(() => vi.unstubAllGlobals());
  const refusal = (headers: Record<string, string>) =>
    new Response(JSON.stringify({ error: 'rate-limited' }), { status: 429, headers: { 'content-type': 'application/json', ...headers } });

  it.each<[Record<string, string>, number | null]>([
    [{ 'retry-after': '7' }, 7],
    [{}, null],
    [{ 'retry-after': '0' }, 1],
    [{ 'retry-after': '5000' }, 600],
    [{ 'retry-after': 'Wed, 21 Oct 2026 07:28:00 GMT' }, null],
  ])('reads the wait of %j as %s seconds', async (headers, seconds) => {
    vi.stubGlobal('fetch', async () => refusal(headers));
    const { getJson } = await import('./api.js');
    await expect(getJson('/api/series')).rejects.toMatchObject({ name: 'HttpError', status: 429, code: 'rate-limited', retryAfterSec: seconds });
  });
});
