import { cleanup, renderHook } from '@testing-library/react';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { stubMedia } from '../testing/dom.js';
import { useMediaQuery } from './useMediaQuery.js';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('useMediaQuery', () => {
  it('tells whether the query matches and follows it', () => {
    let narrow = false;
    const media = stubMedia((query) => query === '(max-width: 899px)' && narrow);
    const { result } = renderHook(() => useMediaQuery('(max-width: 899px)'));
    expect(result.current).toBe(false);
    narrow = true;
    act(() => media.change());
    expect(result.current).toBe(true);
  });
  it('stops listening when the component goes away', () => {
    const media = stubMedia(() => true);
    const { unmount } = renderHook(() => useMediaQuery('(max-width: 899px)'));
    expect(media.listeners.size).toBe(1);
    unmount();
    expect(media.listeners.size).toBe(0);
  });
  it('is false where the browser has no matchMedia', () => {
    vi.stubGlobal('matchMedia', undefined);
    const { result } = renderHook(() => useMediaQuery('(max-width: 899px)'));
    expect(result.current).toBe(false);
  });
});
