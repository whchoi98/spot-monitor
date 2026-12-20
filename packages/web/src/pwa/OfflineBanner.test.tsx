import { cleanup, render, screen } from '@testing-library/react';
import { act } from 'react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { REGIONS, translate } from '@spot-monitor/shared';
import { resetBrowser, stubApi } from '../testing/dom.js';
import { snapshotOf } from '../testing/status.js';

const A = REGIONS[0]!;
const B = REGIONS[1]!;
/** the time on the clock of these tests */
const NOW = 1_797_675_600;
const snapshotPath = (code: string) => `/api/snapshot/${code}`;
const failing = () => {
  throw new TypeError('Failed to fetch');
};

function setOnline(online: boolean): void {
  Object.defineProperty(window.navigator, 'onLine', { value: online, configurable: true });
}
async function go(online: boolean) {
  await act(async () => {
    setOnline(online);
    window.dispatchEvent(new Event(online ? 'online' : 'offline'));
    await vi.advanceTimersByTimeAsync(0);
  });
}

async function mount(answers: Record<string, unknown>, opts: { online?: boolean; lang?: 'ko' | 'en' } = {}) {
  vi.resetModules();
  resetBrowser('/');
  if (opts.lang) localStorage.setItem('sm.lang', opts.lang);
  setOnline(opts.online ?? false);
  const asked = stubApi(answers);
  const [{ OfflineBanner }, time] = await Promise.all([import('./OfflineBanner.js'), import('../app/time.js')]);
  const view = render(<OfflineBanner />);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  return { ...view, asked, clock: (at: number) => time.clockTime(opts.lang ?? 'ko', at) };
}

beforeAll(() => void vi.useFakeTimers());
afterAll(() => void vi.useRealTimers());
beforeAll(() => void vi.setSystemTime(NOW * 1000));
afterEach(() => {
  cleanup();
  setOnline(true);
  vi.unstubAllGlobals();
});

describe('OfflineBanner', () => {
  it('shows nothing and asks for nothing while the browser is online', async () => {
    const { container, asked } = await mount({ [snapshotPath(A.code)]: snapshotOf(A.code, [], {}, NOW - 600) }, { online: true });
    expect(container.textContent).toBe('');
    expect(asked).toEqual([]);
  });

  it('says offline with the time of the last collection it has', async () => {
    const { clock } = await mount({
      [snapshotPath(A.code)]: snapshotOf(A.code, [], {}, NOW - 1800),
      [snapshotPath(B.code)]: snapshotOf(B.code, [], {}, NOW - 600),
    });
    expect(screen.getByRole('status').textContent).toBe(translate('ko', 'offline.banner', { time: clock(NOW - 600) }));
    expect(screen.getByRole('status').textContent).toMatch(/^오프라인, 마지막 수집 시각 \d{2}:\d{2}$/);
  });

  it('counts a snapshot without a price run from when it was built', async () => {
    const built = { ...snapshotOf(A.code, [], {}, NOW - 900), pricesAt: null };
    const { clock } = await mount({ [snapshotPath(A.code)]: built });
    expect(screen.getByRole('status').textContent).toBe(translate('ko', 'offline.banner', { time: clock(NOW - 900) }));
  });

  it('shows the date as well when the last collection was on another day', async () => {
    await mount({ [snapshotPath(A.code)]: snapshotOf(A.code, [], {}, NOW - 3 * 86400) });
    expect(screen.getByRole('status').textContent).toMatch(/^오프라인, 마지막 수집 시각 \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC/);
  });

  it('says that nothing is stored when no snapshot can be read', async () => {
    await mount(Object.fromEntries(REGIONS.map((region) => [snapshotPath(region.code), failing])));
    expect(screen.getByRole('status').textContent).toBe('오프라인, 저장된 수집 데이터가 없습니다');
  });

  it('appears when the connection goes and leaves when it is back', async () => {
    const { container } = await mount({ [snapshotPath(A.code)]: snapshotOf(A.code, [], {}, NOW - 600) }, { online: true });
    expect(screen.queryByRole('status')).toBeNull();
    await go(false);
    expect(screen.getByRole('status').textContent).toContain('오프라인, 마지막 수집 시각');
    await go(true);
    expect(container.textContent).toBe('');
  });

  it('reads in English', async () => {
    const { clock } = await mount({ [snapshotPath(A.code)]: snapshotOf(A.code, [], {}, NOW - 600) }, { lang: 'en' });
    expect(screen.getByRole('status').textContent).toBe(`Offline, last collected at ${clock(NOW - 600)}`);
  });
});
