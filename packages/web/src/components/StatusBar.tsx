import { REGIONS, type RegionInfo, type RegionSnapshot } from '@spot-monitor/shared';
import { usePrefs } from '../app/prefs.js';
import { absoluteTime, useMinuteClock, useNow } from '../app/time.js';
import { useOnline } from '../app/useOnline.js';
import { useResource } from '../app/useResource.js';
import { collectedAt, SNAPSHOT_REFRESH_MS, snapshotPath, STALE_AFTER_SEC } from '../views/status/regionState.js';
import styles from './StatusBar.module.css';
import { ClockTime } from './Time.js';
import { Visitors } from './Visitors.js';

function PricesAt({ region, snapshot }: { region: RegionInfo; snapshot: RegionSnapshot | null }) {
  const { t } = usePrefs();
  const now = useNow();
  const at = snapshot ? collectedAt(snapshot) : null;
  return (
    <span className={styles.item} data-prices={region.short}>
      <span className={styles.code}>{region.short.toUpperCase()}</span> <ClockTime at={at} className={styles.value} />
      {at != null && now - at > STALE_AFTER_SEC ? (
        <>
          {' '}
          <span className={styles.late}>{t('status.stale')}</span>
        </>
      ) : null}
    </span>
  );
}

/**
 * The line at the bottom of every screen: how fresh the data is, how many visitors there are and
 * whether the browser is connected. It reads the snapshots the index strip already asks for; the
 * visitor count is the one request of its own.
 */
export function StatusBar() {
  const { t } = usePrefs();
  const online = useOnline();
  const clock = useMinuteClock();
  // REGIONS never changes, so the hooks keep their order
  const snapshots = REGIONS.map((region) => useResource<RegionSnapshot>(snapshotPath(region.code), { refreshMs: SNAPSHOT_REFRESH_MS }).data);

  // the oldest one: every region's scores are at least as new as the time shown
  let scoresAt: number | null = null;
  for (const snapshot of snapshots) {
    if (snapshot?.scoresAt != null) scoresAt = Math.min(scoresAt ?? snapshot.scoresAt, snapshot.scoresAt);
  }

  return (
    <footer className={styles.bar} aria-label={t('statusbar.label')} data-statusbar="">
      <div className={styles.inner}>
        <div className={styles.group}>
          <span className={styles.label}>{t('statusbar.prices')}</span>
          {REGIONS.map((region, i) => (
            <PricesAt key={region.code} region={region} snapshot={snapshots[i] ?? null} />
          ))}
        </div>
        <span className={styles.item} title={t('statusbar.scoresNote')} data-scores="">
          <span className={styles.label}>{t('statusbar.scores')}</span> <ClockTime at={scoresAt} className={styles.value} />
        </span>
        <div className={styles.end}>
          <Visitors />
          <span className={styles.online} data-online={online}>
            {t(online ? 'statusbar.online' : 'statusbar.offline')}
          </span>
          <time className={styles.value} dateTime={new Date(clock * 1000).toISOString()} title={t('statusbar.clock')} data-clock="">
            {absoluteTime(clock).slice(11)}
          </time>
        </div>
      </div>
    </footer>
  );
}
