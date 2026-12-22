import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { usePlayer } from './usePlayer.js';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));

describe('usePlayer', () => {
  it('starts without a step and without playing', () => {
    const { result } = renderHook(() => usePlayer(3, 1000));
    expect(result.current).toMatchObject({ step: null, playing: false });
    expect(vi.getTimerCount()).toBe(0);
  });
  it('plays from the first step to the last and stops there', () => {
    const { result } = renderHook(() => usePlayer(3, 1000));
    act(() => result.current.toggle());
    expect(result.current).toMatchObject({ step: 0, playing: true });
    wait(1000);
    expect(result.current).toMatchObject({ step: 1, playing: true });
    wait(1000);
    expect(result.current).toMatchObject({ step: 2, playing: true });
    wait(1000);
    expect(result.current).toMatchObject({ step: 2, playing: false });
    expect(vi.getTimerCount()).toBe(0);
  });
  it('pauses on its step, goes on from it, and starts over after the last', () => {
    const { result } = renderHook(() => usePlayer(3, 1000));
    act(() => result.current.toggle());
    wait(1000);
    act(() => result.current.toggle());
    wait(5000);
    expect(result.current).toMatchObject({ step: 1, playing: false });
    act(() => result.current.toggle());
    expect(result.current).toMatchObject({ step: 1, playing: true });
    wait(1000);
    wait(1000);
    expect(result.current).toMatchObject({ step: 2, playing: false });
    act(() => result.current.toggle());
    expect(result.current).toMatchObject({ step: 0, playing: true });
  });
  it('stops playing when a step is picked, and lets go of a step that is picked again', () => {
    const { result } = renderHook(() => usePlayer(3, 1000));
    act(() => result.current.toggle());
    act(() => result.current.pick(2));
    expect(result.current).toMatchObject({ step: 2, playing: false });
    act(() => result.current.pick(2));
    expect(result.current).toMatchObject({ step: null, playing: false });
    act(() => result.current.pick(1));
    act(() => result.current.clear());
    expect(result.current).toMatchObject({ step: null, playing: false });
  });
  it('keeps a step that is picked while it plays: the pick means stop here', () => {
    const { result } = renderHook(() => usePlayer(3, 1000));
    act(() => result.current.toggle());
    wait(1000);
    act(() => result.current.pick(1));
    expect(result.current).toMatchObject({ step: 1, playing: false });
  });
  it('leaves no timer behind', () => {
    const { result, unmount } = renderHook(() => usePlayer(3, 1000));
    act(() => result.current.toggle());
    expect(vi.getTimerCount()).toBe(1);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
