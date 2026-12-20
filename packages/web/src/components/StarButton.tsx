import { usePrefs } from '../app/prefs.js';
import { useWatchlist } from '../app/watchlist.js';
import { StarIcon } from './icons.js';
import styles from './StarButton.module.css';

interface StarButtonProps {
  type: string;
  /** -1 takes the button out of the tab order: a table keeps one row's star in it */
  tabIndex?: number;
}

/** Puts a type on the watchlist or takes it off. Its name says which of the two a press does. */
export function StarButton({ type, tabIndex }: StarButtonProps) {
  const { t } = usePrefs();
  const watch = useWatchlist();
  const on = watch.has(type);
  return (
    <button
      type="button"
      className={styles.star}
      tabIndex={tabIndex}
      aria-pressed={on}
      aria-label={t(on ? 'watch.remove' : 'watch.add', { type })}
      title={t(on ? 'watch.remove' : 'watch.add', { type })}
      onClick={(event) => {
        // the button sits in a table row that opens the type when pressed
        event.stopPropagation();
        watch.toggle(type);
      }}
    >
      <StarIcon filled={on} />
    </button>
  );
}
