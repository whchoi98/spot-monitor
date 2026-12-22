import type { ReactNode } from 'react';
import styles from './ArchView.module.css';
import { readingMs, type Player } from './usePlayer.js';
import { useArchText } from './useArchText.js';

export interface Step {
  id: string;
  title: string;
  /** the one figure or phrase to remember of the step */
  value: string;
  text: string;
  /** the components the step goes through, by name */
  through?: readonly string[];
}

/** How long each step stays while the steps play. */
export const dwellOf = (steps: readonly Step[]): number[] => steps.map((step) => readingMs(`${step.title} ${step.value} ${step.text}`));

interface StepsProps {
  steps: readonly Step[];
  player: Player;
  /** what the steps are the steps of */
  label: string;
  /** what the detail says while no step is chosen */
  overview: string;
}

function Detail({ step, overview }: { step: Step | null; overview: string }): ReactNode {
  const t = useArchText();
  if (!step) return <p className={styles.detailText}>{overview}</p>;
  return (
    <>
      <p className={styles.detailValue}>{step.value}</p>
      <p className={styles.detailText}>{step.text}</p>
      {step.through ? (
        <ul className={styles.through} aria-label={t('arch.through')}>
          {step.through.map((name) => (
            <li key={name}>{name}</li>
          ))}
        </ul>
      ) : null}
    </>
  );
}

/**
 * The steps of a drawing as a row of buttons, and under it what the chosen one means. The place
 * of the explanation is as tall as the longest one from the start: nothing under it moves while
 * the steps play.
 */
export function Steps({ steps, player, label, overview }: StepsProps) {
  const t = useArchText();
  const current = player.step == null ? null : (steps[player.step] ?? null);
  return (
    <div className={styles.steps}>
      <div className={styles.stepBar}>
        <button type="button" className={styles.play} data-play="" onClick={player.toggle}>
          <svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true" focusable="false">
            <path d={player.playing ? 'M2.5 1.5h2.5v9H2.5zM7 1.5h2.5v9H7z' : 'M2.5 1.25v9.5L10.5 6z'} />
          </svg>
          {t(player.playing ? 'arch.pause' : 'arch.play')}
        </button>
        <ol className={styles.stepList} aria-label={label}>
          {steps.map((step, i) => (
            <li key={step.id}>
              <button type="button" className={styles.step} data-step={step.id} aria-pressed={player.step === i} onClick={() => player.pick(i)}>
                <span className={styles.stepNo}>{i + 1}</span>
                <span>{step.title}</span>
              </button>
            </li>
          ))}
        </ol>
      </div>
      <div className={styles.detailStack}>
        {/* read out when a step is chosen; while the steps play by themselves it would never stop talking */}
        <div className={styles.detail} data-detail="" aria-live={player.playing ? 'off' : 'polite'}>
          <Detail step={current} overview={overview} />
        </div>
        {[null, ...steps].map((step) => (
          <div key={step?.id ?? ''} className={`${styles.detail} ${styles.sizer}`} aria-hidden="true">
            <Detail step={step} overview={overview} />
          </div>
        ))}
      </div>
    </div>
  );
}
