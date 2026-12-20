import { cleanup, render } from '@testing-library/react';
import { act } from 'react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { REGIONS } from '@spot-monitor/shared';
import { resetBrowser, stubApi } from '../testing/dom.js';
import { snapshotOf } from '../testing/status.js';

const A = REGIONS[0]!;
const B = REGIONS[1]!;
const C = REGIONS[2]!;
const NOW = 1_797_675_600;
const snapshotPath = (code: string) => `/api/snapshot/${code}`;

function setOnline(online: boolean): void {
  Object.defineProperty(window.navigator, 'onLine', { value: online, configurable: true });
}

async function mount(answers: Record<string, unknown>, lang?: 'en') {
  vi.resetModules();
  resetBrowser('/');
  if (lang) localStorage.setItem('sm.lang', lang);
  const asked = stubApi(answers);
  const [{ StatusBar }, time] = await Promise.all([import('./StatusBar.js'), import('../app/time.js')]);
  const view = render(<StatusBar />);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  const bar = view.container.querySelector<HTMLElement>('footer[data-statusbar]')!;
  return {
    ...view,
    asked,
    bar,
    part: (selector: string) => bar.querySelector<HTMLElement>(selector),
    clock: (at: number) => time.clockTime(lang ?? 'ko', at),
    zoned: (at: number) => time.absoluteTime(at).slice(11),
  };
}

beforeAll(() => void vi.useFakeTimers());
beforeEach(() => void vi.setSystemTime(NOW * 1000));
afterAll(() => void vi.useRealTimers());
afterEach(() => {
  cleanup();
  setOnline(true);
  vi.unstubAllGlobals();
});

describe('StatusBar', () => {
  it('shows for every region when its prices were collected', async () => {
    const { bar, part, clock } = await mount({
      [snapshotPath(A.code)]: snapshotOf(A.code, [], {}, NOW - 600),
      [snapshotPath(B.code)]: snapshotOf(B.code, [], {}, NOW - 300),
    });
    expect(bar.getAttribute('aria-label')).toBe('수집 시각과 연결 상태');
    expect([...bar.querySelectorAll('[data-prices]')].map((el) => el.getAttribute('data-prices'))).toEqual(REGIONS.map((r) => r.short));
    expect(part(`[data-prices="${A.short}"]`)?.textContent).toBe(`${A.short.toUpperCase()} ${clock(NOW - 600)}`);
    expect(part(`[data-prices="${B.short}"]`)?.textContent).toBe(`${B.short.toUpperCase()} ${clock(NOW - 300)}`);
    // no answer for this region
    expect(part(`[data-prices="${C.short}"]`)?.textContent).toBe(`${C.short.toUpperCase()} -`);
  });

  it('says in words which region is late', async () => {
    const { part } = await mount({
      [snapshotPath(A.code)]: snapshotOf(A.code, [], {}, NOW - 1801),
      [snapshotPath(B.code)]: snapshotOf(B.code, [], {}, NOW - 1800),
    });
    expect(part(`[data-prices="${A.short}"]`)?.textContent).toContain('수집 지연');
    expect(part(`[data-prices="${B.short}"]`)?.textContent).not.toContain('수집 지연');
  });

  it('counts a snapshot without a price run from when it was built', async () => {
    const { part, clock } = await mount({ [snapshotPath(A.code)]: { ...snapshotOf(A.code, [], {}, NOW - 900), pricesAt: null } });
    expect(part(`[data-prices="${A.short}"]`)?.textContent).toBe(`${A.short.toUpperCase()} ${clock(NOW - 900)}`);
  });

  it('shows the oldest score collection among the regions, so that no region is older than it says', async () => {
    const { part, clock } = await mount({
      [snapshotPath(A.code)]: { ...snapshotOf(A.code, [], {}, NOW - 60), scoresAt: NOW - 600 },
      [snapshotPath(B.code)]: { ...snapshotOf(B.code, [], {}, NOW - 60), scoresAt: NOW - 1500 },
      [snapshotPath(C.code)]: { ...snapshotOf(C.code, [], {}, NOW - 60), scoresAt: null },
    });
    expect(part('[data-scores]')?.textContent).toBe(`점수 수집 ${clock(NOW - 1500)}`);
  });

  it('shows - for the scores while no region has any', async () => {
    const { part } = await mount({});
    expect(part('[data-scores]')?.textContent).toBe('점수 수집 -');
  });

  it('says whether the browser is online', async () => {
    const { part } = await mount({});
    expect(part('[data-online]')?.getAttribute('data-online')).toBe('true');
    expect(part('[data-online]')?.textContent).toBe('온라인');
    await act(async () => {
      setOnline(false);
      window.dispatchEvent(new Event('offline'));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(part('[data-online]')?.getAttribute('data-online')).toBe('false');
    expect(part('[data-online]')?.textContent).toBe('오프라인');
  });

  it('shows the time of this clock with its zone and moves on with the minute', async () => {
    const { part, zoned } = await mount({});
    expect(part('[data-clock]')?.textContent).toBe(zoned(NOW));
    expect(part('[data-clock]')?.textContent).toMatch(/^\d{2}:\d{2} UTC/);
    expect(part('[data-clock]')?.getAttribute('title')).toBe('현재 시각');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(61_000);
    });
    expect(part('[data-clock]')?.textContent).toBe(zoned(NOW + 61));
    expect(part('[data-clock]')?.textContent).not.toBe(zoned(NOW));
  });

  it('carries the visitor count before the collection times', async () => {
    const { bar, part, asked } = await mount({
      '/api/presence': { active: 3, total: 1284, since: NOW - 86_400, asOf: NOW, windowSec: 90 },
    });
    expect(asked).toContain('/api/presence');
    expect(part('details[data-visitors] [data-active]')?.textContent).toBe('3');
    expect(part('details[data-visitors] [data-total]')?.textContent).toBe('1,284');
    // the count comes first in the right-hand group, the clock stays last
    const order = [...bar.querySelectorAll('[data-visitors], [data-online], [data-clock]')].map((el) => (el.hasAttribute('data-visitors') ? 'visitors' : el.hasAttribute('data-online') ? 'online' : 'clock'));
    expect(order).toEqual(['visitors', 'online', 'clock']);
  });

  it('reads in English', async () => {
    const { bar, part } = await mount({ [snapshotPath(A.code)]: snapshotOf(A.code, [], {}, NOW - 3600) }, 'en');
    expect(bar.getAttribute('aria-label')).toBe('Collection times and connection');
    expect(bar.textContent).toContain('Prices');
    expect(part(`[data-prices="${A.short}"]`)?.textContent).toContain('Collection delayed');
    expect(part('[data-scores]')?.textContent).toContain('Scores');
    expect(part('[data-online]')?.textContent).toBe('Online');
  });
});
