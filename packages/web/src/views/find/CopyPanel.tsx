import { useState } from 'react';
import type { MessageKey } from '@spot-monitor/shared';
import { usePrefs } from '../../app/prefs.js';
import { CodeWindow } from '../../components/CodeWindow.js';
import { CloseIcon } from '../../components/icons.js';
import { Panel } from '../../components/Panel.js';
import { Segmented } from '../../components/Segmented.js';
import { asgOverrides, fewTypes, karpenterRequirements, scoreCommand, typeList, type Selected } from './copy.js';
import styles from './FindView.module.css';
import { keyName } from './labels.js';

const FORMATS = ['types', 'karpenter', 'asg', 'score'] as const;
type Format = (typeof FORMATS)[number];

const FORMAT_LABEL: Record<Format, MessageKey> = {
  types: 'find.copy.types',
  karpenter: 'find.copy.karpenter',
  asg: 'find.copy.asg',
  score: 'find.copy.score',
};
/** What the code is, as the place it goes to names it. */
const WINDOW_TITLE: Record<Format, string> = {
  types: 'instance types',
  karpenter: 'NodePool requirements (karpenter.sh/v1)',
  asg: 'MixedInstancesPolicy Overrides',
  score: 'AWS CLI',
};

export interface CopyPanelProps {
  selected: Selected;
  /** instances needed: the capacity the score command asks for */
  cap: number;
  onRemove(key: string): void;
  onClear(): void;
}

/** The selected candidates, and their types in the formats of the places that ask for Spot capacity. */
export function CopyPanel({ selected, cap, onRemove, onClear }: CopyPanelProps) {
  const { t } = usePrefs();
  const [format, setFormat] = useState<Format>('types');
  const { keys, types, regions, mixedArch } = selected;

  if (keys.length === 0) {
    return (
      <Panel title={t('find.picked.title')} data-panel="picked">
        <p className={styles.quiet}>{t('find.picked.empty')}</p>
      </Panel>
    );
  }

  const code: Record<Format, () => string> = {
    types: () => typeList(types),
    karpenter: () => karpenterRequirements(types),
    asg: () => asgOverrides(types),
    score: () => scoreCommand({ types, regions, cap }),
  };

  return (
    <Panel
      title={t('find.picked.title')}
      meta={t('find.picked.count', { n: keys.length, types: types.length })}
      actions={
        <button type="button" className={styles.link} onClick={onClear}>
          {t('find.picked.clear')}
        </button>
      }
      data-panel="picked"
    >
      <div className={styles.picked}>
        <div className={styles.pickedSide}>
          <ul className={styles.pickedList}>
            {keys.map((key) => {
              const name = keyName(key);
              return (
                <li key={key} className={styles.pickedItem} data-picked={key}>
                  <span className={styles.code}>{name}</span>
                  <button type="button" className={styles.remove} aria-label={`${name} ${t('find.picked.clear')}`} onClick={() => onRemove(key)}>
                    <CloseIcon />
                  </button>
                </li>
              );
            })}
          </ul>
          {fewTypes(types) ? (
            <p className={styles.few} data-few-types="">
              {t('find.fewTypes')}
            </p>
          ) : null}
          {mixedArch.length > 0 ? (
            <p className={styles.few} data-mixed-arch="">
              {t('find.mixedArch', { archs: mixedArch.join(', ') })}
            </p>
          ) : null}
        </div>
        <div className={styles.pickedCode}>
          <Segmented<Format> legend={t('find.copy.format')} name="copy" value={format} options={FORMATS.map((value) => ({ value, label: t(FORMAT_LABEL[value]) }))} onChange={setFormat} />
          <CodeWindow title={WINDOW_TITLE[format]} code={code[format]()} name={format} />
        </div>
      </div>
    </Panel>
  );
}
