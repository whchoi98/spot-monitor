import type { RegionSnapshot } from '@spot-monitor/shared';
import { usePrefs } from '../../app/prefs.js';
import { useNow } from '../../app/time.js';
import { reloadResource, type Resource } from '../../app/useResource.js';
import { Time } from '../../components/Time.js';
import styles from './RegionAge.module.css';
import { collectedAt, loadState, snapshotPath, STALE_AFTER_SEC } from './regionState.js';

interface RegionAgeProps {
  /** region code */
  code: string;
  resource: Resource<RegionSnapshot> | undefined;
}

/**
 * How old the prices of a region are, with a notice once they are older than the collection
 * should let them get. Before the first answer it says what the region is waiting for instead.
 */
export function RegionAge({ code, resource }: RegionAgeProps) {
  const { t } = usePrefs();
  const now = useNow();
  const state = loadState(resource);

  if (state === 'ready' && resource?.data) {
    const at = collectedAt(resource.data);
    return (
      <span className={styles.age} data-part="age">
        <span className={styles.part}>
          {t('summary.collected')} <Time at={at} />
        </span>
        {now - at > STALE_AFTER_SEC ? (
          <>
            {' '}
            <span className={styles.stale}>{t('status.stale')}</span>
          </>
        ) : null}
      </span>
    );
  }
  if (state === 'failed') {
    return (
      <span className={styles.age} data-part="age">
        <span className={styles.failed}>{t('error.loadFailed')}</span>{' '}
        <button type="button" className={styles.retry} onClick={() => reloadResource(snapshotPath(code))}>
          {t('error.retry')}
        </button>
      </span>
    );
  }
  return <span className={styles.age} data-part="age">{t(state === 'notReady' ? 'status.notReady' : 'status.loading')}</span>;
}
