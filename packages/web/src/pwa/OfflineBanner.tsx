import { REGIONS, type RegionSnapshot } from '@spot-monitor/shared';
import { usePrefs } from '../app/prefs.js';
import { clockOrDate, useNow } from '../app/time.js';
import { useOnline } from '../app/useOnline.js';
import { useResource } from '../app/useResource.js';
import { collectedAt, snapshotPath } from '../views/status/regionState.js';
import styles from './Notice.module.css';

/**
 * The latest collection time among the region snapshots this browser can still read, and whether
 * some of them are still being read. While `active` is false nothing is asked for.
 */
function useLastCollected(active: boolean): { at: number | null; pending: boolean } {
  let at: number | null = null;
  let pending = false;
  // REGIONS never changes, so the hooks keep their order
  for (const region of REGIONS) {
    const { data, error } = useResource<RegionSnapshot>(active ? snapshotPath(region.code) : null);
    if (data) at = Math.max(at ?? 0, collectedAt(data));
    else if (!error) pending = true;
  }
  return { at, pending };
}

/**
 * A line under the top bar while the browser has no connection: the data on screen comes from the
 * last collection that was stored, and this says when that was. Online it shows and asks for nothing.
 */
export function OfflineBanner() {
  const { lang, t } = usePrefs();
  const online = useOnline();
  const now = useNow();
  const { at, pending } = useLastCollected(!online);

  if (online) return null;
  // nothing is known yet: say neither a time nor that there is none
  if (at == null && pending) return null;
  return (
    <div className={styles.notice} role="status" data-notice="offline">
      <span className={styles.text}>{at == null ? t('offline.noData') : t('offline.banner', { time: clockOrDate(lang, at, now) })}</span>
    </div>
  );
}
