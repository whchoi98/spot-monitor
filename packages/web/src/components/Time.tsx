import { usePrefs } from '../app/prefs.js';
import { absoluteTime, clockOrDate, relativeTime, useNow } from '../app/time.js';

interface TimeProps {
  /** epoch seconds, or null when the value was never collected */
  at: number | null;
  className?: string;
}

/**
 * A collection time as "5분 전". The exact local time shows on hover and the UTC time is in the markup.
 * An unknown time is '-'.
 */
export function Time({ at, className }: TimeProps) {
  const { lang } = usePrefs();
  const now = useNow();
  if (at == null) return <span className={className}>-</span>;
  return (
    <time className={className} dateTime={new Date(at * 1000).toISOString()} title={absoluteTime(at)}>
      {relativeTime(lang, at, now)}
    </time>
  );
}

/**
 * A time as "10:35" when it is today and with its date when it is not. For a moment the reader
 * compares with a clock: when a region was collected, when the screen last asked.
 */
export function ClockTime({ at, className }: TimeProps) {
  const { lang } = usePrefs();
  const now = useNow();
  if (at == null) return <span className={className}>-</span>;
  return (
    <time className={className} dateTime={new Date(at * 1000).toISOString()} title={absoluteTime(at)}>
      {clockOrDate(lang, at, now)}
    </time>
  );
}
