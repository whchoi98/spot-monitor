import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CATALOG, resetBrowser, stubApi } from '../testing/dom.js';

async function mount(url = '/') {
  vi.resetModules();
  resetBrowser(url);
  stubApi({ '/api/catalog/instances': CATALOG });
  const { TopBar } = await import('./TopBar.js');
  return render(<TopBar />);
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('TopBar', () => {
  it('names the app and marks the current screen in the navigation', async () => {
    await mount('/collect');
    expect(screen.getByRole('link', { name: 'Spot Monitor' }).getAttribute('href')).toBe('/');
    const nav = screen.getByRole('navigation', { name: '화면 전환' });
    expect(nav.querySelector('[aria-current="page"]')?.textContent).toBe('수집 상태');
    expect(screen.getByRole('link', { name: '현황' }).hasAttribute('aria-current')).toBe(false);
  });
  it('changes the screen without loading the page', async () => {
    await mount('/');
    const notPrevented = fireEvent.click(screen.getByRole('link', { name: '수집 상태' }));
    expect(notPrevented).toBe(false);
    expect(location.pathname).toBe('/collect');
    expect(screen.getByRole('link', { name: '수집 상태' }).getAttribute('aria-current')).toBe('page');
  });
  it('leaves a click with a modifier key to the browser', async () => {
    await mount('/');
    const link = screen.getByRole('link', { name: '수집 상태' });
    link.addEventListener('click', (event) => event.preventDefault()); // keep the test page where it is
    fireEvent.click(link, { ctrlKey: true });
    expect(location.pathname).toBe('/');
  });
  it('switches the language of the whole bar', async () => {
    await mount('/');
    expect((screen.getByRole('radio', { name: '한국어' }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole('radio', { name: 'English' }));
    expect(screen.getByRole('link', { name: 'Status' })).toBeTruthy();
    expect(screen.getByRole('navigation', { name: 'Screens' })).toBeTruthy();
    expect(localStorage.getItem('sm.lang')).toBe('en');
    expect(document.documentElement.lang).toBe('en');
  });
  it('marks the whole option of a language, its tooltip included, as that language', async () => {
    await mount('/');
    for (const [value, name] of [['ko', '한국어'], ['en', 'English']] as const) {
      const label = document.querySelector(`input[name="lang"][value="${value}"]`)?.closest('label');
      expect(label?.getAttribute('lang')).toBe(value);
      expect(label?.getAttribute('title')).toBe(name);
    }
    // an option that is not a language carries no mark of its own
    expect(document.querySelector('input[name="theme"][value="dark"]')?.closest('label')?.hasAttribute('lang')).toBe(false);
  });
  it('switches the theme between light, dark and the system setting', async () => {
    await mount('/');
    // dark is where the app starts
    expect((screen.getByRole('radio', { name: '다크' }) as HTMLInputElement).checked).toBe(true);
    expect(document.documentElement.dataset['theme']).toBe('dark');
    fireEvent.click(screen.getByRole('radio', { name: '라이트' }));
    expect(document.documentElement.dataset['theme']).toBe('light');
    expect(localStorage.getItem('sm.theme')).toBe('light');
    fireEvent.click(screen.getByRole('radio', { name: '시스템 설정' }));
    expect(localStorage.getItem('sm.theme')).toBe('system');
    fireEvent.click(screen.getByRole('radio', { name: '다크' }));
    expect(document.documentElement.dataset['theme']).toBe('dark');
  });
  it('has the type search and a way to sign out', async () => {
    await mount('/');
    expect(screen.getByRole('combobox', { name: '인스턴스 타입 검색' })).toBeTruthy();
    expect(screen.getByRole('link', { name: '로그아웃' }).getAttribute('href')).toBe('/auth/logout');
  });
  it('removes the stored API answers before it signs out', async () => {
    await mount('/');
    const remove = vi.fn(async () => true);
    vi.stubGlobal('caches', { delete: remove });
    const assign = vi.spyOn(window.location, 'assign').mockImplementation(() => {});
    const notPrevented = fireEvent.click(screen.getByRole('link', { name: '로그아웃' }));
    expect(notPrevented).toBe(false);
    expect(remove).toHaveBeenCalledWith('sm-data');
    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith('/auth/logout'));
    assign.mockRestore();
  });
  it('signs out all the same when the stored answers cannot be removed', async () => {
    await mount('/');
    vi.stubGlobal('caches', { delete: vi.fn(async () => Promise.reject(new Error('denied'))) });
    const assign = vi.spyOn(window.location, 'assign').mockImplementation(() => {});
    fireEvent.click(screen.getByRole('link', { name: '로그아웃' }));
    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith('/auth/logout'));
    assign.mockRestore();
  });
  it('leaves a sign-out click with a modifier key to the browser', async () => {
    await mount('/');
    const link = screen.getByRole('link', { name: '로그아웃' });
    link.addEventListener('click', (event) => event.preventDefault()); // keep the test page where it is
    const remove = vi.fn(async () => true);
    vi.stubGlobal('caches', { delete: remove });
    fireEvent.click(link, { ctrlKey: true });
    expect(remove).not.toHaveBeenCalled();
  });
});
