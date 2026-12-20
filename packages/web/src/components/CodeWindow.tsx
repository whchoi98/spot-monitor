import { useEffect, useRef, useState } from 'react';
import { usePrefs } from '../app/prefs.js';
import styles from './CodeWindow.module.css';

/** how long the button says that the code was copied */
const SAID_MS = 2000;

interface CodeWindowProps {
  /** what the code is, in the bar of the window */
  title: string;
  code: string;
  /** names the copy button for a test or a script: data-copy */
  name: string;
}

type Said = 'none' | 'copied' | 'failed';

/**
 * Code to take elsewhere, in a box shaped like a terminal window: a bar with the three window
 * buttons, the name of the code and a copy button, and the code under it.
 */
export function CodeWindow({ title, code, name }: CodeWindowProps) {
  const { t } = usePrefs();
  const [said, setSaid] = useState<Said>('none');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (timer.current != null) clearTimeout(timer.current);
    },
    [],
  );
  // what was said was about the code that was on screen then
  useEffect(() => setSaid('none'), [code]);

  const say = (next: Said): void => {
    setSaid(next);
    if (timer.current != null) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = null;
      setSaid('none');
    }, SAID_MS);
  };

  const copy = (): void => {
    // the clipboard is there on a secure page only, and the browser can still refuse
    const clipboard = typeof navigator === 'undefined' ? undefined : navigator.clipboard;
    if (!clipboard) {
      say('failed');
      return;
    }
    clipboard.writeText(code).then(
      () => say('copied'),
      () => say('failed'),
    );
  };

  return (
    <div className={styles.window} role="group" aria-label={title}>
      <div className={styles.bar}>
        <span className={styles.dots} aria-hidden="true">
          <span className={styles.dot} data-dot="close" />
          <span className={styles.dot} data-dot="minimize" />
          <span className={styles.dot} data-dot="zoom" />
        </span>
        <span className={styles.title} data-code-title="">
          {title}
        </span>
        <button type="button" className={styles.copy} data-copy={name} onClick={copy}>
          {t(said === 'copied' ? 'code.copied' : 'code.copy')}
        </button>
      </div>
      {/* a long line scrolls sideways inside the window; the focus lets the keyboard scroll it */}
      <pre className={styles.code} tabIndex={0}>
        <code>{code}</code>
      </pre>
      <p className={said === 'failed' ? styles.failed : styles.quiet} role="status">
        {said === 'copied' ? t('code.copied') : said === 'failed' ? t('code.copyFailed') : ''}
      </p>
    </div>
  );
}
