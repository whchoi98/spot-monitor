import { useEffect } from 'react';
import { ThemeProvider } from 'ztd-charts';
import { chartTheme } from './app/chartTheme.js';
import { usePrefs } from './app/prefs.js';
import { routeLink, useRoute } from './app/router.js';
import { useResource } from './app/useResource.js';
import styles from './App.module.css';
import { RegionStrip } from './components/RegionStrip.js';
import { StatusBar } from './components/StatusBar.js';
import { SCREENS, TopBar } from './components/TopBar.js';
import { OfflineBanner } from './pwa/OfflineBanner.js';
import { UpdatePrompt } from './pwa/UpdatePrompt.js';
import util from './styles/util.module.css';
import { CollectView } from './views/collect/CollectView.js';
import { StatusView } from './views/status/StatusView.js';

/**
 * Asked once a minute on every screen. The service worker answers snapshots and the catalog from
 * its cache, so an expired session would not show there; this request always reaches the server,
 * and its 401 sends the page to the login (app/api.ts).
 */
const SESSION_PATH = '/api/me';
const SESSION_CHECK_MS = 60_000;

export function App() {
  const { lang, resolvedTheme, t } = usePrefs();
  const { path, query } = useRoute();
  const screen = SCREENS.find((s) => s.path === path);
  const title = t(screen ? screen.label : 'notFound.title');
  const appName = t('app.name');
  // the screen of one type names the type in the tab of the browser
  const openType = path === '/' ? query.get('open') : null;
  // the status screen is as tall as the window and scrolls inside; every other screen scrolls as a page
  const fit = path === '/';
  useResource(SESSION_PATH, { refreshMs: SESSION_CHECK_MS });

  useEffect(() => {
    document.title = openType ? `${openType} - ${title} - ${appName}` : `${title} - ${appName}`;
  }, [openType, title, appName]);

  return (
    // every chart below takes its colors and its number and date formats from here
    <ThemeProvider base={resolvedTheme} theme={chartTheme(resolvedTheme)} locale={lang}>
      <div className={fit ? `${styles.shell} ${styles.fit}` : styles.shell}>
        <a className={styles.skip} href="#main">
          {t('skip.toContent')}
        </a>
        {/* one block that keeps its place: the command bar and the index of each region */}
        <div className={styles.top} data-top="">
          <TopBar />
          <RegionStrip />
        </div>
        <OfflineBanner />
        <UpdatePrompt />
        <main id="main" className={styles.main} tabIndex={-1}>
          <div className={styles.page}>
            {/* the navigation already shows which screen this is; a screen that is missing says so in the page */}
            <h1 className={screen ? util.visuallyHidden : styles.title}>{title}</h1>
            {path === '/' ? <StatusView /> : null}
            {path === '/collect' ? <CollectView /> : null}
            {screen ? null : (
              <p className={styles.lead}>
                <a {...routeLink('/')}>{t('notFound.toStatus')}</a>
              </p>
            )}
          </div>
        </main>
        <div className={styles.foot}>
          <StatusBar />
        </div>
      </div>
    </ThemeProvider>
  );
}
