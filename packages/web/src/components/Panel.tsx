import { useId, type HTMLAttributes, type ReactNode } from 'react';
import styles from './Panel.module.css';

interface PanelProps extends Omit<HTMLAttributes<HTMLElement>, 'title'> {
  /** one line, in the language of the page; it names the region */
  title: string;
  /** an identifier beside the title, such as a region code */
  meta?: ReactNode;
  /** controls at the end of the head */
  actions?: ReactNode;
  /** the body has no padding: a table or a list reaches the edges */
  flush?: boolean;
  /** heading level: 2 on a screen, 3 inside a view that has its own heading */
  level?: 2 | 3;
  children: ReactNode;
}

/** One box of the screen grid: a head with a title, and a body. */
export function Panel({ title, meta, actions, flush = false, level = 2, className, children, ...rest }: PanelProps) {
  const id = useId();
  const Heading = level === 2 ? 'h2' : 'h3';
  return (
    <section {...rest} className={className ? `${styles.panel} ${className}` : styles.panel} aria-labelledby={id}>
      <header className={styles.head}>
        <Heading id={id} className={styles.title}>
          {title}
        </Heading>
        {meta != null && <span className={styles.meta}>{meta}</span>}
        {actions != null && <div className={styles.actions}>{actions}</div>}
      </header>
      <div className={flush ? styles.flush : styles.body}>{children}</div>
    </section>
  );
}
