import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import bootScript from '../../public/boot.js?raw';

type Prefs = typeof import('./prefs.js');
let darkListeners: Array<(e: { matches: boolean }) => void> = [];
let systemDark = false;

function setLanguage(language: string): void {
  Object.defineProperty(window.navigator, 'language', { value: language, configurable: true });
}
async function load(): Promise<Prefs> {
  vi.resetModules();
  return import('./prefs.js');
}

beforeEach(() => {
  localStorage.clear();
  document.documentElement.removeAttribute('data-theme');
  document.documentElement.removeAttribute('lang');
  darkListeners = [];
  systemDark = false;
  vi.stubGlobal('matchMedia', (query: string) => ({
    get matches() {
      return query.includes('dark') && systemDark;
    },
    media: query,
    addEventListener: (_: string, fn: (e: { matches: boolean }) => void) => void darkListeners.push(fn),
    removeEventListener: () => {},
  }));
});
afterEach(() => vi.unstubAllGlobals());

describe('usePrefs: language', () => {
  it('starts in Korean for a Korean browser and in English otherwise', async () => {
    setLanguage('ko-KR');
    expect(renderHook((await load()).usePrefs).result.current.lang).toBe('ko');
    setLanguage('en-US');
    expect(renderHook((await load()).usePrefs).result.current.lang).toBe('en');
    setLanguage('ja-JP');
    expect(renderHook((await load()).usePrefs).result.current.lang).toBe('en');
  });
  it('stores the chosen language, sets <html lang> and translates with it', async () => {
    setLanguage('ko-KR');
    const { result } = renderHook((await load()).usePrefs);
    expect(document.documentElement.lang).toBe('ko');
    expect(result.current.t('nav.status')).toBe('현황');
    act(() => result.current.setLang('en'));
    expect(result.current.lang).toBe('en');
    expect(localStorage.getItem('sm.lang')).toBe('en');
    expect(document.documentElement.lang).toBe('en');
    expect(result.current.t('nav.status')).toBe('Status');
  });
  it('uses the stored language over the browser language, and ignores a stored value it does not know', async () => {
    setLanguage('ko-KR');
    localStorage.setItem('sm.lang', 'en');
    expect(renderHook((await load()).usePrefs).result.current.lang).toBe('en');
    localStorage.setItem('sm.lang', 'fr');
    expect(renderHook((await load()).usePrefs).result.current.lang).toBe('ko');
  });
  it('gives every component the same language', async () => {
    const prefs = await load();
    const a = renderHook(prefs.usePrefs);
    const b = renderHook(prefs.usePrefs);
    act(() => a.result.current.setLang('en'));
    expect(b.result.current.lang).toBe('en');
  });
});

describe('usePrefs: theme', () => {
  it('starts dark when nothing is stored, whatever the system setting', async () => {
    systemDark = false;
    const { result } = renderHook((await load()).usePrefs);
    expect([result.current.theme, result.current.resolvedTheme]).toEqual(['dark', 'dark']);
    expect(document.documentElement.dataset['theme']).toBe('dark');
  });
  it('follows the system setting while the preference is system', async () => {
    localStorage.setItem('sm.theme', 'system');
    systemDark = true;
    const { result } = renderHook((await load()).usePrefs);
    expect(result.current.theme).toBe('system');
    expect(result.current.resolvedTheme).toBe('dark');
    expect(document.documentElement.dataset['theme']).toBe('dark');
    act(() => {
      systemDark = false;
      for (const fn of darkListeners) fn({ matches: false });
    });
    expect(result.current.resolvedTheme).toBe('light');
    expect(document.documentElement.dataset['theme']).toBe('light');
  });
  it('stores a chosen theme and sets <html data-theme>', async () => {
    const { result } = renderHook((await load()).usePrefs);
    act(() => result.current.setTheme('dark'));
    expect(result.current.theme).toBe('dark');
    expect(result.current.resolvedTheme).toBe('dark');
    expect(document.documentElement.dataset['theme']).toBe('dark');
    expect(localStorage.getItem('sm.theme')).toBe('dark');
    act(() => {
      systemDark = false;
      for (const fn of darkListeners) fn({ matches: false });
    });
    expect(result.current.resolvedTheme).toBe('dark');
  });
  it('reads the stored theme at the start', async () => {
    localStorage.setItem('sm.theme', 'light');
    systemDark = true;
    const { result } = renderHook((await load()).usePrefs);
    expect([result.current.theme, result.current.resolvedTheme]).toEqual(['light', 'light']);
  });
  it('still works when the browser refuses to store', async () => {
    const setItem = vi.fn(() => {
      throw new DOMException('refused', 'QuotaExceededError');
    });
    vi.stubGlobal('localStorage', { getItem: () => null, setItem });
    const { result } = renderHook((await load()).usePrefs);
    act(() => result.current.setTheme('light'));
    act(() => result.current.setLang('en'));
    expect([result.current.resolvedTheme, result.current.lang]).toEqual(['light', 'en']);
    expect(setItem.mock.calls).toEqual([
      ['sm.theme', 'light'],
      ['sm.lang', 'en'],
    ]);
  });
  it('starts from the defaults when the browser refuses to read', async () => {
    // choices the refusing storage must not give: the test fails on them if the refusal is not met
    localStorage.setItem('sm.theme', 'light');
    localStorage.setItem('sm.lang', 'en');
    setLanguage('ko-KR');
    const getItem = vi.fn((_key: string): string | null => {
      throw new DOMException('refused', 'SecurityError');
    });
    vi.stubGlobal('localStorage', { getItem, setItem: () => {} });
    const { result } = renderHook((await load()).usePrefs);
    expect([result.current.theme, result.current.lang]).toEqual(['dark', 'ko']);
    expect(getItem.mock.calls.map(([key]) => key).sort()).toEqual(['sm.lang', 'sm.theme']);
  });
});

describe('public/boot.js', () => {
  const cases: Array<[theme: string | null, lang: string | null, dark: boolean, browser: string]> = [
    [null, null, false, 'ko-KR'],
    [null, null, true, 'en-US'],
    ['system', null, true, 'ko'],
    ['light', 'en', true, 'ko-KR'],
    ['dark', 'ko', false, 'en-GB'],
    ['purple', 'fr', false, 'ja-JP'],
  ];
  it.each(cases)('sets the theme and the language that prefs sets (stored %s and %s, system dark %s, browser %s)', async (theme, lang, dark, browser) => {
    if (theme != null) localStorage.setItem('sm.theme', theme);
    if (lang != null) localStorage.setItem('sm.lang', lang);
    systemDark = dark;
    setLanguage(browser);
    const root = document.documentElement;
    new Function(bootScript)();
    const fromBoot = [root.dataset['theme'], root.lang];
    root.removeAttribute('data-theme');
    root.removeAttribute('lang');
    renderHook((await load()).usePrefs);
    expect(fromBoot).toEqual([root.dataset['theme'], root.lang]);
    expect(fromBoot[0]).toMatch(/^(light|dark)$/);
  });
  it('starts dark when nothing is stored and follows the system only when that was chosen', () => {
    const root = document.documentElement;
    systemDark = false;
    new Function(bootScript)();
    expect(root.dataset['theme']).toBe('dark');
    localStorage.setItem('sm.theme', 'system');
    new Function(bootScript)();
    expect(root.dataset['theme']).toBe('light');
    localStorage.setItem('sm.theme', 'purple');
    new Function(bootScript)();
    expect(root.dataset['theme']).toBe('dark');
  });
});
