import type { ReactNode } from 'react';
import util from '../styles/util.module.css';
import styles from './Segmented.module.css';

export interface SegmentedOption<T extends string> {
  value: T;
  /** The option's name. It is what the screen shows unless `face` is given. */
  label: string;
  /** Drawn in place of the label (an icon, a short form); the label is then the tooltip and the name read aloud. */
  face?: ReactNode;
  /** Language of the label when it is not the page's. */
  lang?: string;
}

interface SegmentedProps<T extends string> {
  /** what the group chooses, read before the options */
  legend: string;
  name: string;
  value: T;
  options: ReadonlyArray<SegmentedOption<T>>;
  onChange(value: T): void;
}

/** A row of options of which one is on. Native radio buttons underneath, so the arrow keys work as usual. */
export function Segmented<T extends string>({ legend, name, value, options, onChange }: SegmentedProps<T>) {
  return (
    <div className={styles.group} role="radiogroup" aria-label={legend}>
      {options.map((option) => (
        // lang on the label covers its tooltip as well as its text
        <label key={option.value} className={styles.option} lang={option.lang} title={option.face != null ? option.label : undefined}>
          <input
            className={styles.input}
            type="radio"
            name={name}
            value={option.value}
            checked={option.value === value}
            onChange={() => onChange(option.value)}
          />
          {option.face != null ? (
            <>
              <span className={styles.face} aria-hidden="true">
                {option.face}
              </span>
              <span className={util.visuallyHidden}>{option.label}</span>
            </>
          ) : (
            <span className={styles.face}>{option.label}</span>
          )}
        </label>
      ))}
    </div>
  );
}
