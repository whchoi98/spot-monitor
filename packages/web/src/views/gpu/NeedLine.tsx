import { useMemo } from 'react';
import { formatGiBytes, formulaLines, type FitInput, type Need } from '@spot-monitor/shared';
import { usePrefs } from '../../app/prefs.js';
import { CodeWindow } from '../../components/CodeWindow.js';
import { Time } from '../../components/Time.js';
import styles from './GpuView.module.css';

export interface NeedLineProps {
  need: Need;
  /** what the need was estimated from: the formula is written out from it */
  input: FitInput;
  /** when the model was read; null for a size typed by hand */
  fetchedAt: number | null;
}

/** The memory the chosen version is estimated to need, what it is made of, and the formula as code to copy. */
export function NeedLine({ need, input, fetchedAt }: NeedLineProps) {
  const { t } = usePrefs();
  const code = useMemo(() => formulaLines(need, input).join('\n'), [need, input]);
  const parts: ReadonlyArray<[label: string, bytes: number]> = [
    [t('gpu.need.file'), need.fileBytes],
    [t('gpu.need.overhead'), need.overheadBytes],
    [t('gpu.need.kv'), need.kvBytes],
  ];
  return (
    <div className={styles.need} role="group" aria-label={t('gpu.need')} data-need="">
      <p className={styles.total}>
        <span className={styles.needLabel}>{t('gpu.need')}</span> <strong className={styles.needValue}>{formatGiBytes(need.totalBytes)}</strong>{' '}
        <span className={styles.estimate}>({t('gpu.fit.estimate')})</span>
      </p>
      <dl className={styles.parts}>
        {parts.map(([label, bytes]) => (
          <div key={label} className={styles.part}>
            <dt>{label}</dt>
            <dd>{formatGiBytes(bytes)}</dd>
          </div>
        ))}
        {fetchedAt != null ? (
          <div className={styles.part}>
            <dt>{t('gpu.need.fetched')}</dt>
            <dd>
              <Time at={fetchedAt} />
            </dd>
          </div>
        ) : null}
      </dl>
      <details className={styles.formula} data-formula="">
        <summary>{t('gpu.need.formula')}</summary>
        <CodeWindow title={t('gpu.need.formulaTitle')} name="formula" code={code} />
      </details>
    </div>
  );
}
