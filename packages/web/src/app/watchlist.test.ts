import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Mod = typeof import('./watchlist.js');
async function load(): Promise<Mod> {
  vi.resetModules();
  return import('./watchlist.js');
}
beforeEach(() => localStorage.clear());
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/**
 * A browser storage that refuses. happy-dom's own `localStorage` cannot be made to throw through
 * `Storage.prototype`, so the whole global is replaced and the test checks that the refusal was met.
 */
function refuse(name: string): () => never {
  return () => {
    throw new DOMException('refused', name);
  };
}

describe('useWatchlist', () => {
  it('starts empty, adds a type and takes it away again', async () => {
    const { result } = renderHook((await load()).useWatchlist);
    expect(result.current.types).toEqual([]);
    act(() => result.current.toggle('m7g.large'));
    act(() => result.current.toggle('g6e.4xlarge'));
    expect(result.current.types).toEqual(['m7g.large', 'g6e.4xlarge']);
    expect(result.current.has('m7g.large')).toBe(true);
    act(() => result.current.toggle('m7g.large'));
    expect(result.current.types).toEqual(['g6e.4xlarge']);
    expect(result.current.has('m7g.large')).toBe(false);
  });
  it('keeps the list in the browser, under one key', async () => {
    const first = renderHook((await load()).useWatchlist);
    act(() => first.result.current.toggle('m7g.large'));
    expect(JSON.parse(localStorage.getItem('sm.watch')!)).toEqual(['m7g.large']);
    const again = renderHook((await load()).useWatchlist);
    expect(again.result.current.types).toEqual(['m7g.large']);
  });
  it('gives every component the same list', async () => {
    const mod = await load();
    const a = renderHook(mod.useWatchlist);
    const b = renderHook(mod.useWatchlist);
    act(() => a.result.current.toggle('m7g.large'));
    expect(b.result.current.has('m7g.large')).toBe(true);
  });
  it.each([['not json'], ['{"a":1}'], ['"m7g.large"'], ['null'], ['42']])('starts empty when the stored value is %s', async (stored) => {
    localStorage.setItem('sm.watch', stored);
    const { result } = renderHook((await load()).useWatchlist);
    expect(result.current.types).toEqual([]);
    act(() => result.current.toggle('m7g.large'));
    expect(result.current.types).toEqual(['m7g.large']);
  });
  it('keeps only the type names of a stored list that holds other things, each once', async () => {
    localStorage.setItem('sm.watch', JSON.stringify(['m7g.large', 7, null, '', 'm7g.large', { type: 'x' }, 'c6g.large', 'x'.repeat(200)]));
    const { result } = renderHook((await load()).useWatchlist);
    expect(result.current.types).toEqual(['m7g.large', 'c6g.large']);
  });
  it('still works for this page when the browser refuses to store', async () => {
    const setItem = vi.fn(refuse('QuotaExceededError'));
    vi.stubGlobal('localStorage', { getItem: () => null, setItem });
    const { result } = renderHook((await load()).useWatchlist);
    act(() => result.current.toggle('m7g.large'));
    act(() => result.current.toggle('c6g.large'));
    expect(result.current.types).toEqual(['m7g.large', 'c6g.large']);
    act(() => result.current.toggle('m7g.large'));
    expect(result.current.types).toEqual(['c6g.large']);
    expect(setItem).toHaveBeenCalledTimes(3);
  });
  it('starts empty when the browser refuses to read, and still takes a type', async () => {
    // a list the refusing storage must not give: the test fails on it if the refusal is not met
    localStorage.setItem('sm.watch', '["m7g.large"]');
    const getItem = vi.fn(refuse('SecurityError'));
    vi.stubGlobal('localStorage', { getItem, setItem: refuse('SecurityError') });
    const { result } = renderHook((await load()).useWatchlist);
    expect(result.current.types).toEqual([]);
    expect(getItem).toHaveBeenCalledWith('sm.watch');
    act(() => result.current.toggle('c6g.large'));
    expect(result.current.types).toEqual(['c6g.large']);
  });
  it('drops the oldest type when the list is full', async () => {
    const mod = await load();
    localStorage.setItem('sm.watch', JSON.stringify(Array.from({ length: mod.WATCH_MAX }, (_, i) => `m7g.t${i}`)));
    const { result } = renderHook((await load()).useWatchlist);
    act(() => result.current.toggle('c6g.large'));
    expect(result.current.types).toHaveLength(mod.WATCH_MAX);
    expect(result.current.types[0]).toBe('m7g.t1');
    expect(result.current.types.at(-1)).toBe('c6g.large');
  });
  it('follows a change made in another tab', async () => {
    const { result } = renderHook((await load()).useWatchlist);
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'sm.watch', newValue: '["r7g.large"]' }));
    });
    expect(result.current.types).toEqual(['r7g.large']);
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'sm.watch', newValue: null }));
    });
    expect(result.current.types).toEqual([]);
  });
});
