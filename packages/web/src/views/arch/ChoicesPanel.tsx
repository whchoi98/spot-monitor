import { Panel } from '../../components/Panel.js';
import styles from './ArchView.module.css';
import { useArchText } from './useArchText.js';

const CHOICES = ['memory', 'changes', 'layers', 'ahead', 'roles', 'baseline'] as const;

/** Why it is built this way: each choice with its reason and with what was given up for it. */
export function ChoicesPanel() {
  const t = useArchText();
  return (
    <Panel title={t('arch.choices.title')} data-panel="choices">
      <ul className={styles.choices}>
        {CHOICES.map((id) => (
          <li key={id} className={styles.choice} data-choice={id}>
            <h3 className={styles.choiceTitle}>{t(`arch.choices.${id}.title`)}</h3>
            <dl className={styles.reasons}>
              <dt>{t('arch.choices.why')}</dt>
              <dd>{t(`arch.choices.${id}.why`)}</dd>
              <dt>{t('arch.choices.cost')}</dt>
              <dd>{t(`arch.choices.${id}.cost`)}</dd>
            </dl>
          </li>
        ))}
      </ul>
    </Panel>
  );
}
