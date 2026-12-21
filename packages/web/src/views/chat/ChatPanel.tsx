import { useEffect, useId, useRef, useState } from 'react';
import type { ChatErrorReason, MessageKey, StatusResponse } from '@spot-monitor/shared';
import { usePrefs } from '../../app/prefs.js';
import { clockOrDate, useNow } from '../../app/time.js';
import { useMediaQuery } from '../../app/useMediaQuery.js';
import { useOnline } from '../../app/useOnline.js';
import { useResource } from '../../app/useResource.js';
import { CloseIcon } from '../../components/icons.js';
import util from '../../styles/util.module.css';
import { ChatInput } from './ChatInput.js';
import { ChatMessages } from './ChatMessages.js';
import styles from './ChatPanel.module.css';
import { CHAT_PANEL_ID, setChatOpen, useChatOpen } from './chatOpen.js';
import { useChat, type AskFn } from './useChat.js';

/** From this width the panel is a column next to the screen; under it, a dialog over the whole screen. */
export const CHAT_WIDE_QUERY = '(min-width: 1100px)';
/** The resource the collection status reads: it says whether the chatbot is on. */
const STATUS_PATH = '/api/status';
/** The attribute on the document that tells the style sheets how the panel is open. */
const LAYOUT_ATTRIBUTE = 'data-chat';
const EXAMPLES: readonly MessageKey[] = ['chat.example.1', 'chat.example.2', 'chat.example.3', 'chat.example.4'];
/** After these the same question can simply be sent again later. */
const WAIT: readonly ChatErrorReason[] = ['rate-limited', 'daily-limit', 'busy', 'unavailable', 'restarting'];
const COMPOSING_KEY_CODE = 229;

/**
 * The chat panel: a title with "new chat" and close, one line about where a question goes, the
 * conversation (or four example questions while there is none) and the input. It is always in
 * the app and shows nothing while it is closed, so an answer goes on being written when the
 * panel is closed over it and the conversation is there when it opens again.
 *
 * `ask` replaces the request to the server in a test.
 */
export function ChatPanel({ ask }: { ask?: AskFn }) {
  const { lang, t } = usePrefs();
  const open = useChatOpen();
  const modal = !useMediaQuery(CHAT_WIDE_QUERY);
  const online = useOnline();
  const now = useNow();
  const chat = useChat(lang, ask);
  const status = useResource<StatusResponse>(open ? STATUS_PATH : null);
  const [draft, setDraft] = useState('');
  const input = useRef<HTMLTextAreaElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const titleId = useId();
  const examplesId = useId();

  const isOff = status.data?.chat?.enabled === false || chat.notice?.reason === 'chat-off';
  const reason = !online ? t('chat.offline') : isOff ? t('chat.error.chat-off') : null;

  // the style sheets of the app read how the panel is open from the document
  useEffect(() => {
    const root = document.documentElement;
    if (!open) return;
    root.setAttribute(LAYOUT_ATTRIBUTE, modal ? 'modal' : 'docked');
    return () => root.removeAttribute(LAYOUT_ATTRIBUTE);
  }, [open, modal]);

  // Opened by its button, the panel takes the focus: the input next to a screen, the title as a
  // dialog (a phone would open its keyboard over the examples). Closed, it gives the focus back
  // to the button. A panel that is open when the page loads takes nothing.
  const wasOpen = useRef(open);
  useEffect(() => {
    if (wasOpen.current === open) return;
    wasOpen.current = open;
    if (!open) document.querySelector<HTMLElement>('[data-chat-open]')?.focus();
    else if (modal || !input.current || input.current.disabled) heading.current?.focus();
    else input.current.focus();
  }, [open, modal]);

  // as a dialog the panel closes with Escape, before the screen under it reads the key
  useEffect(() => {
    if (!open || !modal) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.keyCode === COMPOSING_KEY_CODE) return;
      event.preventDefault();
      setChatOpen(false);
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [open, modal]);

  if (!open) return null;

  const send = (text: string, fromInput: boolean) => {
    if (chat.busy || reason != null || text.trim() === '') return;
    if (fromInput) setDraft('');
    input.current?.focus();
    void chat.ask(text).then((outcome) => {
      // a question the server did not take is back in the input, unless something was typed meanwhile
      if (outcome === 'refused') setDraft((typed) => (typed === '' ? text.trim() : typed));
    });
  };

  const notice = chat.notice && chat.notice.reason !== 'chat-off' ? chat.notice : null;
  let noticeText: string | null = null;
  if (notice) {
    noticeText = t(notice.key);
    if (notice.retryAt != null) noticeText += `. ${t('chat.retryAt', { time: clockOrDate(lang, notice.retryAt, now) })}`;
    else if (WAIT.includes(notice.reason)) noticeText += `. ${t('chat.retryLater')}`;
  }
  const finished = chat.finishedId == null ? undefined : chat.messages.find((m) => m.id === chat.finishedId);

  return (
    <section
      id={CHAT_PANEL_ID}
      className={`${styles.panel} ${modal ? styles.modal : styles.docked}`}
      role={modal ? 'dialog' : 'complementary'}
      aria-modal={modal ? true : undefined}
      aria-labelledby={titleId}
      data-chat-panel=""
    >
      <header className={styles.head}>
        <h2 id={titleId} ref={heading} className={styles.title} tabIndex={-1}>
          {t('chat.title')}
        </h2>
        <button
          type="button"
          className={styles.headButton}
          data-chat-new=""
          onClick={() => {
            chat.reset();
            input.current?.focus();
          }}
        >
          {t('chat.new')}
        </button>
        <button type="button" className={styles.headButton} aria-label={t('chat.close')} title={t('chat.close')} data-chat-close="" onClick={() => setChatOpen(false)}>
          <CloseIcon />
        </button>
      </header>
      <p className={styles.notice}>{t('chat.notice')}</p>
      {chat.messages.length > 0 ? (
        <ChatMessages
          messages={chat.messages}
          step={chat.step}
          onFollow={() => {
            // over the whole screen the panel would hide the screen the link opened
            if (modal) setChatOpen(false);
          }}
        />
      ) : (
        <div className={styles.examples}>
          <p id={examplesId} className={styles.examplesTitle}>
            {t('chat.examples')}
          </p>
          <ul className={styles.exampleList} aria-labelledby={examplesId}>
            {EXAMPLES.map((key) => (
              <li key={key}>
                <button type="button" className={styles.example} data-chat-example="" disabled={reason != null || chat.busy} onClick={() => send(t(key), false)}>
                  {t(key)}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {/* a screen reader hears that an answer is on its way and then the answer, once and whole */}
      <p className={util.visuallyHidden} role="status">
        {chat.busy ? t('chat.status.answer') : (finished?.text ?? '')}
      </p>
      <div className={styles.foot}>
        {noticeText != null ? (
          <p className={styles.error} role="alert" data-chat-error="">
            {noticeText}
          </p>
        ) : null}
        <ChatInput value={draft} busy={chat.busy} reason={reason} inputRef={input} onChange={setDraft} onSend={() => send(draft, true)} onStop={chat.stop} />
      </div>
    </section>
  );
}
