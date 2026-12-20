import type { ReactNode } from 'react';
import styles from './Stat.module.css';

interface StatProps {
  label: string;
  value: ReactNode;
  /** what the value means or why it is missing, on hover */
  hint?: string;
}

/** A label over its value. It goes inside a StatList. */
export function Stat({ label, value, hint }: StatProps) {
  return (
    <div className={styles.stat}>
      <dt className={styles.label}>{label}</dt>
      <dd className={styles.value} title={hint}>
        {value}
      </dd>
    </div>
  );
}

/** A row of figures that wraps: each cell is as wide as the others. */
export function StatList({ children }: { children: ReactNode }) {
  return <dl className={styles.list}>{children}</dl>;
}
