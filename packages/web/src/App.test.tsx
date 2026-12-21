import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CATALOG, resetBrowser, stubApi } from './testing/dom.js';

const STATUS = {
  now: 1_797_675_600,
  jobs: [{ job: 'prices', region: 'us-east-1', okAt: 1_797_675_000, count: 10, errAt: null, err: null, expectedIntervalSec: 600 }],
  scores: { active: 1, pending: 2, skipped: 0, total: 3, intervalSec: 1800, lastLimitErrAt: null, gpuAllActiveAt: null },
};

async function mount(url = '/') {
  vi.resetModules();
  resetBrowser(url);
  const asked = stubApi({ '/api/catalog/instances': CATALOG, '/api/status': STATUS });
  const { App } = await import('./App.js');
  return { ...render(<App />), asked };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('App', () => {
  it('shows the screen of the address under the top bar', async () => {
    await mount('/');
    expect(screen.getByRole('banner')).toBeTruthy();
    expect(screen.getByRole('main').id).toBe('main');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('현황');
    expect(document.title).toBe('현황 - Spot Monitor');
  });
  it('keeps the command bar and the index strip in one block above the screen and the status bar under it', async () => {
    for (const url of ['/', '/collect']) {
      await mount(url);
      const top = document.querySelector<HTMLElement>('[data-top]')!;
      expect(top.contains(screen.getByRole('banner'))).toBe(true);
      expect(top.querySelector('nav[data-strip]')).not.toBeNull();
      const main = screen.getByRole('main');
      const bar = document.querySelector<HTMLElement>('footer[data-statusbar]')!;
      expect(top.compareDocumentPosition(main) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(main.compareDocumentPosition(bar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(main.contains(bar)).toBe(false);
      cleanup();
    }
  });
  it('keeps the name of the screen as the first heading for a reader that goes by headings', async () => {
    await mount('/collect');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('수집 상태');
  });
  it('shows the status screen at the root address only', async () => {
    await mount('/');
    expect(await screen.findByRole('search', { name: '필터' })).toBeTruthy();
    expect(screen.getByRole('table')).toBeTruthy();
    fireEvent.click(screen.getByRole('link', { name: '수집 상태' }));
    expect(screen.queryByRole('search', { name: '필터' })).toBeNull();
    expect(document.querySelector('tr[data-type]')).toBeNull();
  });
  it('shows the collection status at its address only', async () => {
    await mount('/collect');
    expect(await screen.findByRole('heading', { level: 2, name: '수집 작업' })).toBeTruthy();
    expect(document.querySelector('tr[data-job="prices"]')).not.toBeNull();
    fireEvent.click(screen.getByRole('link', { name: '현황' }));
    expect(screen.queryByRole('heading', { level: 2, name: '수집 작업' })).toBeNull();
    expect(document.querySelector('tr[data-job]')).toBeNull();
  });
  it('shows the finder at its address only', async () => {
    await mount('/find');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('조건 검색');
    expect(document.title).toBe('조건 검색 - Spot Monitor');
    expect(document.querySelector('[data-view="find"]')).not.toBeNull();
    expect(screen.queryByRole('search', { name: '필터' })).toBeNull();
    fireEvent.click(screen.getByRole('link', { name: '현황' }));
    expect(document.querySelector('[data-view="find"]')).toBeNull();
  });
  it('shows the GPU screen at its address only', async () => {
    await mount('/gpu');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('GPU와 모델');
    expect(document.title).toBe('GPU와 모델 - Spot Monitor');
    expect(document.querySelector('[data-view="gpu"]')).not.toBeNull();
    fireEvent.click(screen.getByRole('link', { name: '현황' }));
    expect(document.querySelector('[data-view="gpu"]')).toBeNull();
  });
  it('shows the forecast screen at its address only', async () => {
    await mount('/forecast');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('예측');
    expect(document.title).toBe('예측 - Spot Monitor');
    expect(document.querySelector('[data-view="forecast"]')).not.toBeNull();
    expect(screen.getByRole('link', { name: '예측' }).getAttribute('aria-current')).toBe('page');
    fireEvent.click(screen.getByRole('link', { name: '현황' }));
    expect(document.querySelector('[data-view="forecast"]')).toBeNull();
  });
  it('follows the address to the collection status, with or without a trailing slash', async () => {
    await mount('/collect/');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('수집 상태');
    fireEvent.click(screen.getByRole('link', { name: '현황' }));
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('현황');
    expect(document.title).toBe('현황 - Spot Monitor');
  });
  it('says so for an address without a screen and offers the status screen', async () => {
    await mount('/nowhere');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('없는 화면입니다');
    fireEvent.click(screen.getByRole('link', { name: '현황으로 이동' }));
    expect(location.pathname).toBe('/');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('현황');
  });
  it('asks nothing about a session: the site is open to everyone', async () => {
    const { asked } = await mount('/collect');
    expect(asked).not.toContain('/api/me');
  });
  it('shows the visitor count at the bottom of every screen', async () => {
    for (const path of ['/', '/find', '/collect']) {
      const { container, asked } = await mount(path);
      expect(container.querySelector('footer[data-statusbar] details[data-visitors]'), path).not.toBeNull();
      expect(asked, path).toContain('/api/presence');
      cleanup();
    }
  });
  it('says so under the top bar while the browser is offline', async () => {
    Object.defineProperty(window.navigator, 'onLine', { value: false, configurable: true });
    try {
      await mount('/collect');
      const banner = await vi.waitFor(() => {
        const found = document.querySelector<HTMLElement>('[data-notice="offline"]');
        if (!found) throw new Error('no offline notice yet');
        return found;
      });
      expect(banner.getAttribute('role')).toBe('status');
      expect(banner.textContent).toContain('오프라인');
      // the top bar is the first header of the page; a panel of the screen has a header of its own, inside its section
      const topBar = document.querySelector('header');
      expect(topBar?.closest('section')).toBeNull();
      expect(topBar!.compareDocumentPosition(banner) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(banner.compareDocumentPosition(screen.getByRole('main')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    } finally {
      Object.defineProperty(window.navigator, 'onLine', { value: true, configurable: true });
    }
  });
  it('lets the keyboard skip the top bar', async () => {
    await mount('/');
    expect(screen.getByRole('link', { name: '본문으로 건너뛰기' }).getAttribute('href')).toBe('#main');
  });
  it('gives the charts the theme and the language of the app', async () => {
    const { container } = await mount('/');
    const charts = () => container.querySelector('[data-ztd-theme]');
    expect(charts()?.getAttribute('data-ztd-theme')).toBe('dark');
    expect(charts()?.getAttribute('lang')).toBe('ko');
    fireEvent.click(screen.getByRole('radio', { name: '라이트' }));
    fireEvent.click(screen.getByRole('radio', { name: 'English' }));
    expect(charts()?.getAttribute('data-ztd-theme')).toBe('light');
    expect(charts()?.getAttribute('lang')).toBe('en');
    expect(document.title).toBe('Status - Spot Monitor');
  });
});
