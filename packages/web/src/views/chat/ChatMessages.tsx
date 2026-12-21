import { useEffect, useRef } from 'react';
import type { MouseEvent } from 'react';
import { usePrefs, type Prefs } from '../../app/prefs.js';
import { routeLink } from '../../app/router.js';
import { absoluteTime, clockOrDate, useNow } from '../../app/time.js';
import util from '../../styles/util.module.css';
import styles from './ChatPanel.module.css';
import { refHref, refLabel } from './chatRefs.js';
import type { ChatMessage } from './chatStore.js';
import type { ChatStep } from './useChat.js';

/** The list follows the answer being written while its end is within this many pixels of the edge. */
const NEAR_END_PX = 48;

interface RefLink {
  href: string;
  text: string;
}

/**
 * The places an answer read, one link per address. A reference without a screen has no link, and
 * links that would read the same get a number.
 */
function linksOf(message: ChatMessage, t: Prefs['t']): RefLink[] {
  const links: RefLink[] = [];
  for (const ref of message.refs) {
    const href = refHref(ref);
    if (href == null || links.some((link) => link.href === href)) continue;
    const label = refLabel(ref);
    links.push({ href, text: t(label.key, label.vars) });
  }
  const total = new Map<string, number>();
  for (const link of links) total.set(link.text, (total.get(link.text) ?? 0) + 1);
  const seen = new Map<string, number>();
  return links.map((link) => {
    if ((total.get(link.text) ?? 0) < 2) return link;
    const n = (seen.get(link.text) ?? 0) + 1;
    seen.set(link.text, n);
    return { href: link.href, text: `${link.text} ${n}` };
  });
}

/** Under a finished answer: when the data it read was collected, and the screens that show that data. */
function Under({ message, onFollow }: { message: ChatMessage; onFollow(): void }) {
  const { lang, t } = usePrefs();
  const now = useNow();
  const links = linksOf(message, t);
  if (message.dataAt == null && links.length === 0) return null;

  return (
    <div className={styles.under}>
      {message.dataAt != null ? (
        <p className={styles.at} data-chat-at="">
          <time dateTime={new Date(message.dataAt * 1000).toISOString()} title={absoluteTime(message.dataAt)}>
            {t('chat.dataAt', { time: clockOrDate(lang, message.dataAt, now) })}
          </time>
        </p>
      ) : null}
      {links.length > 0 ? (
        <ul className={styles.refs}>
          {links.map((link) => {
            const route = routeLink(link.href);
            const onClick = (event: MouseEvent<HTMLAnchorElement>) => {
              // a click the browser keeps for itself (a new tab) leaves this screen as it is
              const own = !event.defaultPrevented && event.button === 0 && !(event.metaKey || event.ctrlKey || event.shiftKey || event.altKey);
              route.onClick(event);
              if (own) onFollow();
            };
            return (
              <li key={link.href}>
                <a data-chat-ref="" href={route.href} onClick={onClick}>
                  {link.text}
                </a>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}

interface ChatMessagesProps {
  messages: readonly ChatMessage[];
  /** what the answer being written waits for */
  step: ChatStep | null;
  /** a link under an answer opened a screen of the app */
  onFollow(): void;
}

/**
 * The conversation: a question at the right on one step of background, an answer at the left as
 * plain text. The list is not a live region: the panel reads a finished answer once, in one piece.
 */
export function ChatMessages({ messages, step, onFollow }: ChatMessagesProps) {
  const { t } = usePrefs();
  const log = useRef<HTMLDivElement>(null);
  /** the reader is at the end of the list, so new text keeps the end in view */
  const atEnd = useRef(true);
  const shown = useRef(0);

  useEffect(() => {
    const box = log.current;
    if (!box) return;
    // a new question is always brought into view
    if (messages.length !== shown.current) {
      shown.current = messages.length;
      atEnd.current = true;
    }
    if (atEnd.current) box.scrollTop = box.scrollHeight;
  });

  const stepText = step?.tool ? t(`chat.tool.${step.tool}`) : t(`chat.status.${step?.phase ?? 'start'}`);

  return (
    <div
      ref={log}
      className={styles.log}
      role="group"
      aria-label={t('chat.log')}
      // a box that scrolls takes the keyboard focus, or it cannot be scrolled without a pointer
      tabIndex={0}
      onScroll={(event) => {
        const box = event.currentTarget;
        atEnd.current = box.scrollHeight - box.scrollTop - box.clientHeight < NEAR_END_PX;
      }}
    >
      <ol className={styles.list}>
        {messages.map((message) => (
          <li key={message.id} className={message.role === 'user' ? styles.user : styles.assistant} data-chat-msg={message.role} data-state={message.state}>
            <span className={util.visuallyHidden}>{t(`chat.role.${message.role}`)} </span>
            {message.text !== '' ? <p className={styles.text}>{message.text}</p> : null}
            {message.state === 'streaming' ? (
              <p className={styles.step} data-chat-step="">
                {stepText}
              </p>
            ) : null}
            {message.role === 'assistant' && message.state === 'cut' ? (
              <p className={styles.cut} data-chat-cut="">
                {t('chat.cut')}
              </p>
            ) : null}
            {message.role === 'assistant' && message.state !== 'streaming' ? <Under message={message} onFollow={onFollow} /> : null}
          </li>
        ))}
      </ol>
    </div>
  );
}
