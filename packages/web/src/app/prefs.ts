import { useSyncExternalStore } from 'react';
import { isLang, translate, type Lang, type MessageKey, type MessageParams } from '@spot-monitor/shared';

export type ThemePref = 'light' | 'dark' | 'system';
export type ResolvedTheme = 'light' | 'dark';

export interface Prefs {
  lang: Lang;
  setLang(lang: Lang): void;
  theme: ThemePref;
  resolvedTheme: ResolvedTheme;
  setTheme(theme: ThemePref): void;
  t(key: MessageKey, params?: MessageParams): string;
}

// public/boot.js reads the same two keys before the first paint; prefs.test.ts checks that both agree.
const LANG_KEY = 'sm.lang';
const THEME_KEY = 'sm.theme';
const DARK_QUERY = '(prefers-color-scheme: dark)';

function isThemePref(value: unknown): value is ThemePref {
  return value === 'light' || value === 'dark' || value === 'system';
}

function readStored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStored(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // storage is refused (private mode, quota): the choice still holds for this page
  }
}

function browserLang(): Lang {
  return navigator.language.toLowerCase().startsWith('ko') ? 'ko' : 'en';
}

const darkMedia = typeof matchMedia === 'function' ? matchMedia(DARK_QUERY) : null;

let lang: Lang = (() => {
  const stored = readStored(LANG_KEY);
  return isLang(stored) ? stored : browserLang();
})();
let theme: ThemePref = (() => {
  const stored = readStored(THEME_KEY);
  // dark unless the user chose otherwise; following the system is one of the choices
  return isThemePref(stored) ? stored : 'dark';
})();
let systemDark = darkMedia?.matches ?? false;

const listeners = new Set<() => void>();

function setLang(next: Lang): void {
  writeStored(LANG_KEY, next);
  lang = next;
  publish();
}

function setTheme(next: ThemePref): void {
  writeStored(THEME_KEY, next);
  theme = next;
  publish();
}

/** One immutable object per change, so every component re-renders with the same values. */
function snapshotOf(): Prefs {
  const current = lang;
  return {
    lang: current,
    setLang,
    theme,
    resolvedTheme: theme === 'system' ? (systemDark ? 'dark' : 'light') : theme,
    setTheme,
    t: (key, params) => translate(current, key, params),
  };
}

let snapshot = snapshotOf();

function applyToDocument(): void {
  const root = document.documentElement;
  root.lang = snapshot.lang;
  root.dataset['theme'] = snapshot.resolvedTheme;
}

function publish(): void {
  snapshot = snapshotOf();
  applyToDocument();
  for (const notify of listeners) notify();
}

applyToDocument();

darkMedia?.addEventListener('change', (event) => {
  systemDark = event.matches;
  publish();
});

// a change made in another tab of this app
window.addEventListener('storage', (event) => {
  if (event.key === LANG_KEY && isLang(event.newValue)) lang = event.newValue;
  else if (event.key === THEME_KEY && isThemePref(event.newValue)) theme = event.newValue;
  else return;
  publish();
});

function subscribe(notify: () => void): () => void {
  listeners.add(notify);
  return () => listeners.delete(notify);
}

export function usePrefs(): Prefs {
  return useSyncExternalStore(subscribe, () => snapshot);
}
