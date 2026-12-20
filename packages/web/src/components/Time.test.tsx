import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetBrowser } from '../testing/dom.js';

const NOW = Date.UTC(2026, 11, 19, 10, 20, 0);

async function load() {
  vi.resetModules();
  resetBrowser();
  return (await import('./Time.js')).Time;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('Time', () => {
  it('shows a dash when there is no time', async () => {
    const Time = await load();
    const { container } = render(<Time at={null} />);
    expect(container.textContent).toBe('-');
    expect(container.querySelector('time')).toBeNull();
  });
  it('shows how long ago it was, with the exact time for machines and on hover', async () => {
    const Time = await load();
    const { container } = render(<Time at={NOW / 1000 - 300} />);
    const el = container.querySelector('time');
    expect(el?.textContent).toBe('5분 전');
    expect(el?.getAttribute('datetime')).toBe('2026-12-19T10:15:00.000Z');
    expect(el?.getAttribute('title')).toMatch(/^2026-12-19 \d\d:15 UTC/);
  });
  it('keeps up as time passes', async () => {
    const Time = await load();
    const { container } = render(<Time at={NOW / 1000 - 300} />);
    act(() => {
      vi.advanceTimersByTime(5 * 60_000);
    });
    expect(container.querySelector('time')?.textContent).toBe('10분 전');
  });
});

describe('ClockTime', () => {
  async function loadClock() {
    vi.resetModules();
    resetBrowser();
    return (await import('./Time.js')).ClockTime;
  }

  it('shows a dash when there is no time', async () => {
    const ClockTime = await loadClock();
    const { container } = render(<ClockTime at={null} />);
    expect(container.textContent).toBe('-');
    expect(container.querySelector('time')).toBeNull();
  });
  it('shows the hour and minute of a time today, with the exact time for machines and on hover', async () => {
    const ClockTime = await loadClock();
    const { container } = render(<ClockTime at={NOW / 1000 - 300} />);
    const el = container.querySelector('time');
    expect(el?.textContent).toMatch(/^\d{2}:15$/);
    expect(el?.getAttribute('datetime')).toBe('2026-12-19T10:15:00.000Z');
    expect(el?.getAttribute('title')).toMatch(/^2026-12-19 \d\d:15 UTC/);
  });
  it('shows the date as well for a time on another day', async () => {
    const ClockTime = await loadClock();
    const { container } = render(<ClockTime at={NOW / 1000 - 3 * 86400} />);
    expect(container.querySelector('time')?.textContent).toMatch(/^2026-12-16 \d\d:20 UTC/);
  });
});
