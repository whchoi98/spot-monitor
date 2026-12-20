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
