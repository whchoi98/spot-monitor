import { CHAT, type ChatRef, type ChatTurn } from '@spot-monitor/shared';
import { isChatRef } from './chatRefs.js';

// The conversation as the panel shows it, kept in the storage of the browser tab: it is there
// after a reload and gone when the tab is closed. The server keeps no conversation.

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  /** the places on the screen that show what an answer read */
  refs: ChatRef[];
  /** the oldest collection time an answer read, epoch seconds */
  dataAt: number | null;
  /** streaming: an answer being written; cut: an answer that was stopped, ran out of length or failed */
  state: 'streaming' | 'done' | 'cut';
}

export const CHAT_STORE_KEY = 'sm.chat';
const MAX_STORED = 40;
/** What an earlier answer contributes to the next question. */
const MAX_ANSWER_CHARS = 1500;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

function messageOf(raw: unknown): ChatMessage | null {
  if (!isObject(raw)) return null;
  const { id, role, text, refs, dataAt, state } = raw;
  if (typeof id !== 'string' || (role !== 'user' && role !== 'assistant') || typeof text !== 'string' || !Array.isArray(refs)) return null;
  if (dataAt !== null && (typeof dataAt !== 'number' || !Number.isFinite(dataAt))) return null;
  if (state !== 'done' && state !== 'cut') return null;
  return { id, role, text, refs: refs.filter(isChatRef), dataAt, state };
}

/** The stored conversation; empty when there is none or the stored value is not one. Never throws. */
export function loadChat(): ChatMessage[] {
  try {
    const raw: unknown = JSON.parse(sessionStorage.getItem(CHAT_STORE_KEY) ?? '[]');
    if (!Array.isArray(raw)) return [];
    const list: ChatMessage[] = [];
    for (const item of raw) {
      const message = messageOf(item);
      if (!message) return [];
      list.push(message);
    }
    return list.slice(-MAX_STORED);
  } catch {
    return [];
  }
}

/** Stores the newest 40 messages. An answer that is still being written is not stored. Never throws. */
export function saveChat(list: ChatMessage[]): void {
  try {
    sessionStorage.setItem(CHAT_STORE_KEY, JSON.stringify(list.filter((m) => m.state !== 'streaming').slice(-MAX_STORED)));
  } catch {
    // a full or closed storage: the conversation stays on screen until the page is left
  }
}

export function clearChat(): void {
  try {
    sessionStorage.removeItem(CHAT_STORE_KEY);
  } catch {
    // nothing was stored either
  }
}

/**
 * What goes to the server with a new question: the newest finished questions with their answers
 * (six turns at most, an answer cut to 1,500 characters, the oldest pair dropped until they have
 * 4,000 characters together), then the question. A question whose answer was cut, failed or is
 * still being written stays out with that answer: the model would read half an answer as its own.
 */
export function turnsFor(list: ChatMessage[], question: string): ChatTurn[] {
  /** The first `max` UTF-16 units, without the first half of a character that needs two (an emoji): half of one is not valid text for the server. */
  const cut = (text: string, max: number): string => {
    const head = text.slice(0, max);
    const last = head.charCodeAt(head.length - 1);
    return text.length > max && last >= 0xd800 && last <= 0xdbff ? head.slice(0, -1) : head;
  };
  const pairs: Array<[ChatTurn, ChatTurn]> = [];
  for (let i = 0; i + 1 < list.length; i++) {
    const asked = list[i];
    const answered = list[i + 1];
    if (asked?.role !== 'user' || answered?.role !== 'assistant' || answered.state !== 'done') continue;
    const text = cut(answered.text, MAX_ANSWER_CHARS);
    if (asked.text.trim() === '' || text.trim() === '') continue;
    pairs.push([{ role: 'user', text: cut(asked.text, CHAT.maxQuestionChars) }, { role: 'assistant', text }]);
    i++;
  }
  const kept = pairs.slice(-Math.floor(CHAT.maxTurns / 2));
  const size = (): number => kept.reduce((sum, [asked, answered]) => sum + asked.text.length + answered.text.length, 0);
  while (kept.length > 0 && size() > CHAT.maxHistoryChars) kept.shift();
  return [...kept.flat(), { role: 'user', text: question }];
}
