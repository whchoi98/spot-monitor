import { useCallback, useEffect, useRef, useState } from 'react';
import { CHAT, type ChatErrorReason, type Lang, type MessageKey, type ToolName } from '@spot-monitor/shared';
import { askChat } from './chatClient.js';
import { clearChat, loadChat, saveChat, turnsFor, type ChatMessage } from './chatStore.js';

export type AskFn = typeof askChat;

/**
 * How a question ended: with an answer, with an error after the answer began, refused before it
 * began (the question is not in the list), stopped by the user or by a new conversation, or not
 * asked at all.
 */
export type AskOutcome = 'answered' | 'failed' | 'refused' | 'stopped' | 'ignored';

/** Why the last question got no answer, and the time it can be sent again (epoch seconds) when the server named one. */
export interface ChatNotice {
  key: MessageKey;
  reason: ChatErrorReason;
  retryAt: number | null;
}

/** What the answer being written waits for; `tool` is the tool when the server named it. */
export interface ChatStep {
  phase: 'start' | 'tool' | 'answer';
  tool: ToolName | null;
}

export interface Chat {
  messages: ChatMessage[];
  /** an answer is being written */
  busy: boolean;
  step: ChatStep | null;
  notice: ChatNotice | null;
  /** the answer that was finished last in this page; null for answers read from the storage */
  finishedId: string | null;
  ask(question: string): Promise<AskOutcome>;
  stop(): void;
  reset(): void;
}

interface Run {
  controller: AbortController;
  answerId: string;
  /** the server began the answer: its first event came */
  began: boolean;
  /** the answer called a tool already */
  usedTool: boolean;
}

let serial = 0;
/** An id no other message of this tab has: the time keeps it apart from the stored ones. */
const newId = (): string => `m${Date.now().toString(36)}-${(serial++).toString(36)}`;

const noticeKey = (reason: ChatErrorReason): MessageKey => `chat.error.${reason}`;

/**
 * The conversation of the chat panel: its messages, kept in the storage of the tab, and the one
 * question that may be on its way. `ask` adds the question and an empty answer and fills the
 * answer from the events of `askChat`.
 */
export function useChat(lang: Lang, ask: AskFn = askChat): Chat {
  // the list is read by events that arrive outside a render, so the ref is what they change
  const list = useRef<ChatMessage[]>([]);
  const [messages, setMessages] = useState<ChatMessage[]>(() => (list.current = loadChat()));
  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState<ChatStep | null>(null);
  const [notice, setNotice] = useState<ChatNotice | null>(null);
  const [finishedId, setFinishedId] = useState<string | null>(null);
  const run = useRef<Run | null>(null);

  /** `store` is false for a change that only an answer being written has: that answer is not stored. */
  const commit = useCallback((next: ChatMessage[], store: boolean) => {
    list.current = next;
    setMessages(next);
    if (store) saveChat(next);
  }, []);

  const leave = useCallback(() => {
    run.current = null;
    setBusy(false);
    setStep(null);
  }, []);

  const send = useCallback(
    async (raw: string): Promise<AskOutcome> => {
      const question = raw.trim();
      if (run.current || question === '' || question.length > CHAT.maxQuestionChars) return 'ignored';
      const turns = turnsFor(list.current, question);
      const asked: ChatMessage = { id: newId(), role: 'user', text: question, refs: [], dataAt: null, state: 'done' };
      const answer: ChatMessage = { id: newId(), role: 'assistant', text: '', refs: [], dataAt: null, state: 'streaming' };
      const mine: Run = { controller: new AbortController(), answerId: answer.id, began: false, usedTool: false };
      run.current = mine;
      commit([...list.current, asked, answer], true);
      setBusy(true);
      setStep(null);
      setNotice(null);
      setFinishedId(null);
      const change = (to: (m: ChatMessage) => ChatMessage, store = false) =>
        commit(
          list.current.map((m) => (m.id === answer.id ? to(m) : m)),
          store,
        );

      const result = await ask(
        { lang, turns },
        {
          signal: mine.controller.signal,
          onEvent(e) {
            if (run.current !== mine) return;
            mine.began = true;
            switch (e.event) {
              case 'status':
                setStep({ phase: e.phase, tool: e.tool ?? null });
                // the few words a model writes before it looks something up are not the answer
                if (e.phase === 'tool' && !mine.usedTool) {
                  mine.usedTool = true;
                  change((m) => ({ ...m, text: '' }));
                }
                break;
              case 'delta':
                change((m) => ({ ...m, text: m.text + e.text }));
                break;
              case 'ref':
                change((m) => (m.refs.length < CHAT.maxRefs ? { ...m, refs: [...m.refs, e.ref] } : m));
                break;
              case 'done':
                change((m) => ({ ...m, dataAt: e.dataAt, state: e.stop === 'end' ? 'done' : 'cut' }), true);
                break;
              case 'error':
                // askChat ends with the reason instead of handing this on
                break;
            }
          },
        },
      );

      // stopped, or a new conversation began: what the request ended with is not for the screen any more
      if (run.current !== mine) return 'stopped';
      leave();
      if (result.ok) {
        setFinishedId(answer.id);
        return 'answered';
      }
      setNotice({
        key: noticeKey(result.reason),
        reason: result.reason,
        retryAt: result.retryAfterSec == null ? null : Math.floor(Date.now() / 1000) + result.retryAfterSec,
      });
      if (!mine.began) {
        // refused before an answer began: the question goes back to whoever asked, to be sent again
        commit(
          list.current.filter((m) => m.id !== asked.id && m.id !== answer.id),
          true,
        );
        return 'refused';
      }
      // half an answer would read as a whole one
      change((m) => ({ ...m, text: '', refs: [], dataAt: null, state: 'cut' }), true);
      return 'failed';
    },
    [ask, commit, lang, leave],
  );

  const stop = useCallback(() => {
    const mine = run.current;
    if (!mine) return;
    leave();
    mine.controller.abort();
    commit(
      list.current.map((m) => (m.id === mine.answerId ? { ...m, state: 'cut' as const } : m)),
      true,
    );
  }, [commit, leave]);

  const reset = useCallback(() => {
    const mine = run.current;
    leave();
    mine?.controller.abort();
    commit([], false);
    clearChat();
    setNotice(null);
    setFinishedId(null);
  }, [commit, leave]);

  // a question whose screen is gone has nobody to answer
  useEffect(
    () => () => {
      run.current?.controller.abort();
      run.current = null;
    },
    [],
  );

  return { messages, busy, step, notice, finishedId, ask: send, stop, reset };
}
