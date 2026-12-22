import { useEffect, useRef, type KeyboardEvent } from 'react';
import { usePrefs } from '../app/prefs.js';
import { usePresence } from '../app/presence.js';
import { absoluteTime, clockTime } from '../app/time.js';
import styles from './StatusBar.module.css';

/**
 * How many browsers are on the site now and how many have ever been, in the line at the bottom
 * of every screen. Opened, it says what is counted, since when and when the numbers were read.
 * A number that was not read is never shown as one: the words say what is missing.
 */
export function Visitors() {
  const { lang, t } = usePrefs();
  const { state, data, checkedAt } = usePresence();
  const box = useRef<HTMLDetailsElement>(null);

  // a press anywhere else closes the note
  useEffect(() => {
    const close = (event: PointerEvent): void => {
      const details = box.current;
      if (details?.open && event.target instanceof Node && !details.contains(event.target)) details.open = false;
    };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, []);

  const escape = (event: KeyboardEvent<HTMLDetailsElement>): void => {
    const details = event.currentTarget;
    if (event.key !== 'Escape' || !details.open) return;
    details.open = false;
    details.querySelector('summary')?.focus();
  };

  const number = (value: number): string => value.toLocaleString(lang);
  const checked = checkedAt == null ? null : clockTime(lang, checkedAt);

  return (
    <details ref={box} className={styles.visitors} data-visitors={state} onKeyDown={escape}>
      <summary className={styles.visitorsSummary} title={t('visitors.basis')}>
        {data ? (
          <>
            <span className={styles.item}>
              {t('visitors.active')}{' '}
              <span className={styles.value} data-active="">
                {number(data.active)}
              </span>
            </span>{' '}
            <span className={styles.item}>
              {t('visitors.total')}{' '}
              <span className={styles.value} data-total="">
                {number(data.total)}
              </span>
            </span>
            {state === 'stale' && checked ? (
              <>
                {' '}
                <span className={styles.late} data-stale="">
                  {t('visitors.stale')} {checked}
                </span>
              </>
            ) : null}
          </>
        ) : (
          t(state === 'loading' ? 'visitors.loading' : 'visitors.failed')
        )}
      </summary>
      <div className={styles.note} data-visitors-note="">
        <p className={styles.noteTitle}>{t('visitors.basis')}</p>
        {/* the length of "now" comes with the numbers */}
        {data ? <p>{t('visitors.basis.active', { n: data.windowSec })}</p> : null}
        <p>{t('visitors.basis.total')}</p>
        <p data-cookie="">{t('visitors.basis.cookie')}</p>
        <dl className={styles.noteFacts}>
          <div>
            <dt>{t('visitors.since')}</dt>
            <dd data-since="">{data?.since != null ? absoluteTime(data.since) : '-'}</dd>
          </div>
          <div>
            <dt>{t('visitors.stale')}</dt>
            <dd data-checked="">{checked ?? '-'}</dd>
          </div>
        </dl>
      </div>
    </details>
  );
}
