import { useEffect } from 'react';
import { ThemeProvider } from 'ztd-charts';
import { chartTheme } from './app/chartTheme.js';
import { usePrefs } from './app/prefs.js';
import { routeLink, useRoute } from './app/router.js';
import styles from './App.module.css';
import { RegionStrip } from './components/RegionStrip.js';
import { StatusBar } from './components/StatusBar.js';
import { SCREENS, TopBar } from './components/TopBar.js';
import { OfflineBanner } from './pwa/OfflineBanner.js';
import { UpdatePrompt } from './pwa/UpdatePrompt.js';
import util from './styles/util.module.css';
import { ArchView } from './views/arch/ArchView.js';
import { ChatPanel } from './views/chat/ChatPanel.js';
import { CollectView } from './views/collect/CollectView.js';
import { FindView } from './views/find/FindView.js';
import { ForecastView } from './views/forecast/ForecastView.js';
import { GpuView } from './views/gpu/GpuView.js';
import { StatusView } from './views/status/StatusView.js';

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
            {path === '/find' ? <FindView /> : null}
            {path === '/gpu' ? <GpuView /> : null}
            {path === '/forecast' ? <ForecastView /> : null}
            {path === '/collect' ? <CollectView /> : null}
            {path === '/architecture' ? <ArchView /> : null}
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
      {/* after the screen and outside it: a column at its right on a wide screen, a dialog over it on a narrow one */}
      <ChatPanel />
    </ThemeProvider>
  );
}
