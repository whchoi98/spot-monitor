import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DWELL_MS, readingMs, usePlayer } from './usePlayer.js';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));

describe('readingMs', () => {
  it('gives a long text the time to read it, and a short one the time of every step', () => {
    expect(readingMs('one two three')).toBe(DWELL_MS);
    expect(readingMs(Array.from({ length: 30 }, () => 'word').join(' '))).toBe(10_000);
    expect(readingMs('  한   단어씩\n셉니다 ')).toBe(DWELL_MS);
  });
});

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
  it('stays on each step for the time of that step', () => {
    const { result } = renderHook(() => usePlayer(3, [1000, 3000, 1000]));
    act(() => result.current.toggle());
    wait(1000);
    expect(result.current).toMatchObject({ step: 1, playing: true });
    wait(2900);
    expect(result.current).toMatchObject({ step: 1, playing: true });
    wait(100);
    expect(result.current).toMatchObject({ step: 2, playing: true });
    wait(1000);
    expect(result.current).toMatchObject({ step: 2, playing: false });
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
