import { useEffect, useRef } from 'react';
import { LANG_NAMES, type Lang, type MessageKey } from '@spot-monitor/shared';
import { usePrefs, type ThemePref } from '../app/prefs.js';
import { routeLink, useRoute } from '../app/router.js';
import { MoonIcon, SunIcon, SystemIcon } from './icons.js';
import { Segmented, type SegmentedOption } from './Segmented.js';
import styles from './TopBar.module.css';
import { TypeSearch } from './TypeSearch.js';
import { ChatIcon } from './icons.js';
import { CHAT_PANEL_ID, setChatOpen, useChatOpen } from '../views/chat/chatOpen.js';

/** The screens of the app in the order of the navigation. Plans 2 to 4 add theirs here. */
export const SCREENS: ReadonlyArray<{ path: string; label: MessageKey }> = [
  { path: '/', label: 'nav.status' },
  { path: '/find', label: 'nav.find' },
  { path: '/gpu', label: 'nav.gpu' },
  { path: '/forecast', label: 'nav.forecast' },
  { path: '/collect', label: 'nav.collect' },
  { path: '/architecture', label: 'nav.arch' },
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

/** On a narrow screen the names of the screens scroll: brings the current one into view, with a part of its neighbours to show that there are more. */
function showCurrent(nav: HTMLElement | null): void {
  const link = nav?.querySelector('[aria-current="page"]');
  if (!nav || !link) return;
  const [box, at] = [nav.getBoundingClientRect(), link.getBoundingClientRect()];
  if (at.left >= box.left && at.right <= box.right) return;
  nav.scrollLeft += (at.left + at.right - box.left - box.right) / 2;
}

/** App name, screen switch, type search, language, theme and sign-out: the same on every screen. */
export function TopBar() {
  const { lang, setLang, theme, setTheme, t } = usePrefs();
  const { path } = useRoute();
  const chatOpen = useChatOpen();
  const nav = useRef<HTMLElement>(null);

  useEffect(() => {
    showCurrent(nav.current);
    // the names have another width once their font is there
    void document.fonts?.ready.then(() => showCurrent(nav.current));
  }, [path, lang]);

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
          <nav ref={nav} className={styles.nav} aria-label={t('nav.label')}>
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
          {/* the same button opens and closes the chat panel; its name says which. The icon alone on a narrow screen */}
          <button
            type="button"
            className={styles.chat}
            data-chat-open=""
            aria-label={t(chatOpen ? 'chat.close' : 'chat.open')}
            aria-expanded={chatOpen}
            aria-controls={CHAT_PANEL_ID}
            onClick={() => setChatOpen(!chatOpen)}
          >
            <ChatIcon />
            <span className={styles.wide}>{t(chatOpen ? 'chat.close' : 'chat.open')}</span>
          </button>
        </div>
      </div>
    </header>
  );
}
