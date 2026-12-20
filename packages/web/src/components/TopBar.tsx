import type { MouseEvent } from 'react';
import { LANG_NAMES, type Lang, type MessageKey } from '@spot-monitor/shared';
import { usePrefs, type ThemePref } from '../app/prefs.js';
import { routeLink, useRoute } from '../app/router.js';
import { clearDataCache } from '../pwa/register.js';
import { MoonIcon, SignOutIcon, SunIcon, SystemIcon } from './icons.js';
import { Segmented, type SegmentedOption } from './Segmented.js';
import styles from './TopBar.module.css';
import { TypeSearch } from './TypeSearch.js';

const SIGN_OUT_PATH = '/auth/logout';

/** Signing out first removes the API answers the service worker stored, then leaves for the sign-out address. */
function signOut(event: MouseEvent<HTMLAnchorElement>): void {
  // a click with a modifier key or another button opens the link the browser's way
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  void clearDataCache().then(() => location.assign(SIGN_OUT_PATH));
}

/** The screens of the app in the order of the navigation. Plans 2 to 4 add theirs here. */
export const SCREENS: ReadonlyArray<{ path: string; label: MessageKey }> = [
  { path: '/', label: 'nav.status' },
  { path: '/collect', label: 'nav.collect' },
];

const LANG_OPTIONS: ReadonlyArray<SegmentedOption<Lang>> = (['ko', 'en'] as const).map((lang) => ({
  value: lang,
  label: LANG_NAMES[lang],
  lang,
  // the full name where there is room, the code on a narrow screen
  face: (
    <>
      <span className={styles.wide}>{LANG_NAMES[lang]}</span>
      <span className={styles.narrow}>{lang.toUpperCase()}</span>
    </>
  ),
}));

/** App name, screen switch, type search, language, theme and sign-out: the same on every screen. */
export function TopBar() {
  const { lang, setLang, theme, setTheme, t } = usePrefs();
  const { path } = useRoute();

  const themeOptions: ReadonlyArray<SegmentedOption<ThemePref>> = [
    { value: 'light', label: t('theme.light'), face: <SunIcon /> },
    { value: 'dark', label: t('theme.dark'), face: <MoonIcon /> },
    { value: 'system', label: t('theme.system'), face: <SystemIcon /> },
  ];

  return (
    <header className={styles.bar}>
      <div className={styles.inner}>
        <div className={styles.lead}>
          <a className={styles.brand} {...routeLink('/')}>
            {t('app.name')}
          </a>
          <nav className={styles.nav} aria-label={t('nav.label')}>
            {SCREENS.map((screen) => (
              <a
                key={screen.path}
                className={styles.navLink}
                aria-current={screen.path === path ? 'page' : undefined}
                {...routeLink(screen.path)}
              >
                {t(screen.label)}
              </a>
            ))}
          </nav>
        </div>
        <div className={styles.tools}>
          <TypeSearch />
          <Segmented legend={t('lang.label')} name="lang" value={lang} options={LANG_OPTIONS} onChange={setLang} />
          <Segmented legend={t('theme.label')} name="theme" value={theme} options={themeOptions} onChange={setTheme} />
          <a className={styles.signOut} href={SIGN_OUT_PATH} title={t('account.signOut')} aria-label={t('account.signOut')} onClick={signOut}>
            <SignOutIcon />
          </a>
        </div>
      </div>
    </header>
  );
}
