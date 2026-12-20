import { useSyncExternalStore } from 'react';
import { usePrefs } from '../app/prefs.js';
import { CloseIcon } from '../components/icons.js';
import styles from './Notice.module.css';
import { applyUpdate, dismissUpdate, subscribeUpdate, updateState } from './register.js';

/**
 * A line under the top bar once a new version of the app is installed and waiting. Reloading
 * switches to it; closing the line keeps the current version until the app is opened again.
 * It shows once: a closed notice does not come back for this page.
 */
export function UpdatePrompt() {
  const { t } = usePrefs();
  const { available } = useSyncExternalStore(subscribeUpdate, updateState);

  if (!available) return null;
  return (
    <div className={styles.notice} role="status" data-notice="update">
      <span className={styles.text}>{t('update.available')}</span>
      <button type="button" className={styles.action} onClick={applyUpdate}>
        {t('update.reload')}
      </button>
      <button type="button" className={styles.close} aria-label={t('update.dismiss')} title={t('update.dismiss')} onClick={dismissUpdate}>
        <CloseIcon />
      </button>
    </div>
  );
}
