import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Mod = typeof import('./useResource.js');
const respond = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

async function load(fetchImpl: typeof fetch): Promise<Mod> {
  vi.resetModules();
  vi.stubGlobal('fetch', fetchImpl);
  return import('./useResource.js');
}

beforeEach(() => vi.stubGlobal('location', { assign: vi.fn(), pathname: '/', search: '' }));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('useResource', () => {
  it('loads the path and reports when it was loaded', async () => {
    const mod = await load(async () => respond({ n: 1 }));
    const { result } = renderHook(() => mod.useResource<{ n: number }>('/api/status'));
    expect(result.current).toMatchObject({ data: null, error: null, loadedAt: null });
    await waitFor(() => expect(result.current.data).toEqual({ n: 1 }));
    expect(result.current.loadedAt).toBeTypeOf('number');
    expect(result.current.offline).toBe(false);
  });
  it('asks once when two components use the same path', async () => {
    let calls = 0;
    const mod = await load(async () => (calls++, respond({ n: calls })));
    const a = renderHook(() => mod.useResource<{ n: number }>('/api/catalog/instances'));
    const b = renderHook(() => mod.useResource<{ n: number }>('/api/catalog/instances'));
    await waitFor(() => expect(b.result.current.data).toEqual({ n: 1 }));
    expect(a.result.current.data).toEqual({ n: 1 });
    expect(calls).toBe(1);
  });
  it('does nothing for a null path', async () => {
    let calls = 0;
    const mod = await load(async () => (calls++, respond({})));
    const { result } = renderHook(() => mod.useResource(null));
    expect(result.current).toEqual({ data: null, error: null, loadedAt: null, offline: false });
    expect(calls).toBe(0);
  });
  it('keeps the last data and marks offline when a refresh cannot reach the server', async () => {
    let fail = false;
    const mod = await load(async () => {
      if (fail) throw new TypeError('Failed to fetch');
      return respond({ n: 1 });
    });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { result } = renderHook(() => mod.useResource<{ n: number }>('/api/status', { refreshMs: 1000 }));
    await waitFor(() => expect(result.current.data).toEqual({ n: 1 }));
    fail = true;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1100);
    });
    await waitFor(() => expect(result.current.offline).toBe(true));
    expect(result.current.data).toEqual({ n: 1 });
    expect(result.current.error).toBeInstanceOf(TypeError);
    fail = false;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1100);
    });
    await waitFor(() => expect(result.current.offline).toBe(false));
    expect(result.current.error).toBeNull();
  });
  it('reports the error of a failed first load without marking offline', async () => {
    const mod = await load(async () => respond({ error: 'snapshot-not-ready' }, 503));
    const { result } = renderHook(() => mod.useResource('/api/snapshot/us-east-1'));
    await waitFor(() => expect(result.current.error).toMatchObject({ status: 503 }));
    expect(result.current.data).toBeNull();
    expect(result.current.offline).toBe(false);
  });
  it('stops refreshing when no component uses the path', async () => {
    let calls = 0;
    const mod = await load(async () => (calls++, respond({})));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { result, unmount } = renderHook(() => mod.useResource('/api/status', { refreshMs: 1000 }));
    await waitFor(() => expect(result.current.data).not.toBeNull());
    unmount();
    await vi.advanceTimersByTimeAsync(5000);
    expect(calls).toBe(1);
  });
  it('loads the new path when the path changes', async () => {
    const mod = await load(async (input) => respond({ path: String(input) }));
    const { result, rerender } = renderHook(({ path }) => mod.useResource<{ path: string }>(path), { initialProps: { path: '/api/snapshot/us-east-1' } });
    await waitFor(() => expect(result.current.data?.path).toBe('/api/snapshot/us-east-1'));
    rerender({ path: '/api/snapshot/us-west-2' });
    await waitFor(() => expect(result.current.data?.path).toBe('/api/snapshot/us-west-2'));
  });
});
