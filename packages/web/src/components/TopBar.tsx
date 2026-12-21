import { LANG_NAMES, type Lang, type MessageKey } from '@spot-monitor/shared';
import { usePrefs, type ThemePref } from '../app/prefs.js';
import { routeLink, useRoute } from '../app/router.js';
import { MoonIcon, SunIcon, SystemIcon } from './icons.js';
import { Segmented, type SegmentedOption } from './Segmented.js';
import styles from './TopBar.module.css';
import { TypeSearch } from './TypeSearch.js';

/** The screens of the app in the order of the navigation. Plans 2 to 4 add theirs here. */
export const SCREENS: ReadonlyArray<{ path: string; label: MessageKey }> = [
  { path: '/', label: 'nav.status' },
  { path: '/find', label: 'nav.find' },
  { path: '/gpu', label: 'nav.gpu' },
  { path: '/forecast', label: 'nav.forecast' },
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
        </div>
      </div>
    </header>
  );
}
