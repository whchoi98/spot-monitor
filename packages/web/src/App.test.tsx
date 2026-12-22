import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CATALOG, resetBrowser, stubApi } from './testing/dom.js';
import { stubMedia } from './testing/dom.js';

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
  it('shows the architecture screen at its address only', async () => {
    await mount('/architecture');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('구조');
    expect(document.title).toBe('구조 - Spot Monitor');
    expect(document.querySelector('[data-view="arch"]')).not.toBeNull();
    expect(screen.getByRole('link', { name: '구조' }).getAttribute('aria-current')).toBe('page');
    fireEvent.click(screen.getByRole('link', { name: '현황' }));
    expect(document.querySelector('[data-view="arch"]')).toBeNull();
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

describe('App, the chat panel', () => {
  const WIDE = '(min-width: 1100px)';
  const STORED = [
    { id: 'q1', role: 'user', text: '서울 최저 가격', refs: [], dataAt: null, state: 'done' },
    { id: 'a1', role: 'assistant', text: '가장 싼 타입은 g6e.xlarge입니다', refs: [], dataAt: 1_797_675_000, state: 'done' },
  ];

  async function mountChat(opts: { wide?: boolean; stored?: boolean; open?: boolean } = {}) {
    vi.resetModules();
    resetBrowser('/collect');
    if (opts.stored) sessionStorage.setItem('sm.chat', JSON.stringify(STORED));
    if (opts.open) sessionStorage.setItem('sm.chat.open', '1');
    stubMedia((query) => query === WIDE && opts.wide === true);
    stubApi({ '/api/catalog/instances': CATALOG, '/api/status': STATUS });
    const { App } = await import('./App.js');
    return render(<App />);
  }
  const opener = () => document.querySelector<HTMLButtonElement>('[data-chat-open]')!;
  const panel = () => document.querySelector<HTMLElement>('[data-chat-panel]');

  afterEach(() => {
    document.documentElement.removeAttribute('data-chat');
  });

  it('is closed until its button is pressed and then open, as the button says', async () => {
    await mountChat({ wide: true });
    expect(panel()).toBeNull();
    expect(document.documentElement.hasAttribute('data-chat')).toBe(false);
    expect(screen.getByRole('button', { name: '챗봇 열기' })).toBe(opener());
    expect(opener().getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(opener());
    expect(panel()).not.toBeNull();
    expect(opener().getAttribute('aria-expanded')).toBe('true');
    expect(opener().getAttribute('aria-controls')).toBe(panel()!.id);
    expect(screen.getAllByRole('button', { name: '챗봇 닫기' })).toContain(opener());

    fireEvent.click(opener());
    expect(panel()).toBeNull();
    expect(opener().getAttribute('aria-expanded')).toBe('false');
  });
  it('stands after the screen, outside its main part', async () => {
    await mountChat({ wide: true });
    fireEvent.click(opener());
    const main = screen.getByRole('main');
    expect(main.contains(panel())).toBe(false);
    expect(document.querySelector('[data-top]')!.contains(panel())).toBe(false);
    expect(main.compareDocumentPosition(panel()!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
  it('keeps the panel and the conversation when the screen changes', async () => {
    await mountChat({ wide: true, stored: true });
    fireEvent.click(opener());
    const texts = () => [...document.querySelectorAll('[data-chat-msg]')].map((m) => m.textContent);
    expect(texts()).toHaveLength(2);
    const before = texts();

    fireEvent.click(screen.getByRole('link', { name: '조건 검색' }));
    expect(location.pathname).toBe('/find');
    expect(panel()).not.toBeNull();
    expect(texts()).toEqual(before);
    expect(opener().getAttribute('aria-expanded')).toBe('true');
  });
  it('covers a narrow screen as a dialog: Escape closes it and the focus is back on its button', async () => {
    await mountChat({ wide: false });
    fireEvent.click(opener());
    expect(panel()!.getAttribute('role')).toBe('dialog');
    expect(panel()!.getAttribute('aria-modal')).toBe('true');
    expect(document.documentElement.getAttribute('data-chat')).toBe('modal');
    // the focus is in the dialog, on its title: a phone does not open its keyboard over the examples
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 2, name: '챗봇' }));
    // the screen under the dialog is out of reach: the only button that closes is the dialog's own
    expect(screen.getAllByRole('button', { name: '챗봇 닫기' })).toEqual([panel()!.querySelector('[data-chat-close]')]);
    expect(screen.queryByRole('main')).toBeNull();

    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(panel()).toBeNull();
    expect(document.documentElement.hasAttribute('data-chat')).toBe(false);
    expect(document.activeElement).toBe(opener());
  });
  it('sits next to a wide screen with the focus in its input, and gives the focus back to its button when it is closed', async () => {
    await mountChat({ wide: true });
    fireEvent.click(opener());
    expect(panel()!.getAttribute('role')).toBe('complementary');
    expect(document.documentElement.getAttribute('data-chat')).toBe('docked');
    expect(document.activeElement).toBe(document.querySelector('textarea[name="chat"]'));

    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(panel()).not.toBeNull();
    fireEvent.click(panel()!.querySelector<HTMLButtonElement>('[data-chat-close]')!);
    expect(panel()).toBeNull();
    expect(document.activeElement).toBe(opener());
  });
  it('gives the focus to its title when the input is off', async () => {
    Object.defineProperty(window.navigator, 'onLine', { value: false, configurable: true });
    try {
      await mountChat({ wide: true });
      fireEvent.click(opener());
      expect(document.querySelector<HTMLTextAreaElement>('textarea[name="chat"]')!.disabled).toBe(true);
      expect(document.activeElement).toBe(screen.getByRole('heading', { level: 2, name: '챗봇' }));
    } finally {
      Object.defineProperty(window.navigator, 'onLine', { value: true, configurable: true });
    }
  });
  it('is open again after a reload, without taking the focus', async () => {
    await mountChat({ wide: true, open: true, stored: true });
    expect(panel()).not.toBeNull();
    expect(opener().getAttribute('aria-expanded')).toBe('true');
    expect(document.querySelectorAll('[data-chat-msg]')).toHaveLength(2);
    expect(panel()!.contains(document.activeElement)).toBe(false);
  });
});
});
