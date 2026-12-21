import { useId, useLayoutEffect, useRef } from 'react';
import type { KeyboardEvent, RefObject } from 'react';
import { CHAT } from '@spot-monitor/shared';
import { usePrefs } from '../../app/prefs.js';
import styles from './ChatPanel.module.css';

/** From this many characters on the input says how many are left. */
const COUNT_FROM = 450;
/** The key code a browser gives a key that belongs to a composition. */
const COMPOSING_KEY_CODE = 229;

/** A question of at most 500 characters, never ending in half of a character that takes two units. */
function clip(text: string): string {
  if (text.length <= CHAT.maxQuestionChars) return text;
  const cut = text.slice(0, CHAT.maxQuestionChars);
  return /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut;
}

interface ChatInputProps {
  value: string;
  /** an answer is being written: the button stops it */
  busy: boolean;
  /** why no question can be sent now; null when one can */
  reason: string | null;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  onChange(value: string): void;
  onSend(): void;
  onStop(): void;
}

/**
 * The question: one to four lines. Enter sends and Shift+Enter starts a line. An Enter that
 * belongs to a composition (Hangul being put together) chooses the text and does not send it.
 */
export function ChatInput({ value, busy, reason, inputRef, onChange, onSend, onStop }: ChatInputProps) {
  const { t } = usePrefs();
  const base = useId();
  const composing = useRef(false);
  const off = reason != null;
  const counted = value.length >= COUNT_FROM;
  const described = [off ? `${base}-reason` : null, counted ? `${base}-left` : null].filter(Boolean).join(' ');

  // as tall as its text; the style sheet stops it at four lines
  useLayoutEffect(() => {
    const box = inputRef.current;
    if (!box) return;
    box.style.height = 'auto';
    const need = box.scrollHeight + box.offsetHeight - box.clientHeight;
    if (need > 0) box.style.height = `${need}px`;
  }, [inputRef, value]);

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== 'Enter' || event.shiftKey) return;
    if (composing.current || event.nativeEvent.isComposing || event.keyCode === COMPOSING_KEY_CODE) return;
    event.preventDefault();
    if (!busy) onSend();
  };

  return (
    <div className={styles.entry}>
      {off ? (
        <p id={`${base}-reason`} className={styles.reason} data-chat-reason="">
          {reason}
        </p>
      ) : null}
      <div className={styles.row}>
        <textarea
          ref={inputRef}
          className={styles.input}
          name="chat"
          rows={1}
          maxLength={CHAT.maxQuestionChars}
          value={value}
          placeholder={t('chat.placeholder')}
          aria-label={t('chat.placeholder')}
          aria-describedby={described === '' ? undefined : described}
          disabled={off}
          autoComplete="off"
          enterKeyHint="send"
          onChange={(event) => onChange(clip(event.target.value))}
          onKeyDown={onKeyDown}
          onCompositionStart={() => {
            composing.current = true;
          }}
          onCompositionEnd={() => {
            composing.current = false;
          }}
        />
        {/* one button for both, so that the focus stays where it is when an answer begins and ends */}
        <button type="button" className={styles.send} data-chat-send="" disabled={!busy && (off || value.trim() === '')} onClick={busy ? onStop : onSend}>
          {t(busy ? 'chat.stop' : 'chat.send')}
        </button>
      </div>
      {counted ? (
        <p id={`${base}-left`} className={styles.left} data-chat-left="">
          {t('chat.left', { n: CHAT.maxQuestionChars - value.length })}
        </p>
      ) : null}
    </div>
  );
}
