import { CHAT, parseChatRequest } from '@spot-monitor/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CHAT_STORE_KEY, clearChat, loadChat, saveChat, turnsFor, type ChatMessage } from './chatStore.js';

let n = 0;
const message = (role: ChatMessage['role'], text: string, over: Partial<ChatMessage> = {}): ChatMessage => ({ id: `m${++n}`, role, text, refs: [], dataAt: null, state: 'done', ...over });
const pair = (question: string, answer: string, over: Partial<ChatMessage> = {}): ChatMessage[] => [message('user', question), message('assistant', answer, over)];

beforeEach(() => sessionStorage.clear());
afterEach(() => vi.unstubAllGlobals());

describe('the stored conversation', () => {
  it('reads back what was saved', () => {
    const list = [
      ...pair('서울 최저 가격', 'm7g.large가 가장 낮습니다.', { refs: [{ kind: 'type', type: 'm7g.large', region: 'icn' }], dataAt: 1_797_811_200 }),
      ...pair('more', 'cut here', { state: 'cut' }),
    ];
    saveChat(list);
    expect(loadChat()).toEqual(list);
    expect(sessionStorage.getItem(CHAT_STORE_KEY)).toContain('m7g.large');
  });
  it('is empty before anything is saved and after it is cleared', () => {
    expect(loadChat()).toEqual([]);
    saveChat(pair('q', 'a'));
    clearChat();
    expect(loadChat()).toEqual([]);
    expect(sessionStorage.getItem(CHAT_STORE_KEY)).toBeNull();
  });
  it('is empty for a stored value that is not a conversation', () => {
    const good = pair('q', 'a');
    const bad: unknown[] = [
      '{"broken',
      '{"list":[]}',
      '"text"',
      'null',
      JSON.stringify([{ ...good[0], role: 'system' }]),
      JSON.stringify([{ ...good[0], text: 7 }]),
      JSON.stringify([{ ...good[0], id: null }]),
      JSON.stringify([{ ...good[1], state: 'pending' }]),
      JSON.stringify([{ ...good[1], dataAt: 'now' }]),
      JSON.stringify([{ ...good[1], refs: 'none' }]),
      JSON.stringify([good[0], null]),
    ];
    for (const value of bad) {
      sessionStorage.setItem(CHAT_STORE_KEY, String(value));
      expect(loadChat(), String(value)).toEqual([]);
    }
  });
  it('drops a reference it does not know and keeps the message', () => {
    const [question, answer] = pair('q', 'a', { refs: [{ kind: 'type', type: 'g6.xlarge', region: null }] });
    sessionStorage.setItem(CHAT_STORE_KEY, JSON.stringify([question, { ...answer, refs: [{ kind: 'page', url: 'https://example.com' }, ...(answer?.refs ?? [])] }]));
    expect(loadChat()).toEqual([question, answer]);
  });
  it('keeps the newest 40 messages', () => {
    const list = Array.from({ length: 41 }, (_, i) => message(i % 2 === 0 ? 'user' : 'assistant', `text ${i}`));
    saveChat(list);
    const loaded = loadChat();
    expect(loaded).toHaveLength(40);
    expect(loaded[0]?.text).toBe('text 1');
    expect(loaded.at(-1)?.text).toBe('text 40');
    expect(JSON.parse(sessionStorage.getItem(CHAT_STORE_KEY) ?? '[]')).toHaveLength(40);
    // a stored list that is longer, written by another version, is read to the same length
    sessionStorage.setItem(CHAT_STORE_KEY, JSON.stringify(list));
    expect(loadChat().map((m) => m.text)).toEqual(loaded.map((m) => m.text));
  });
  it('does not save an answer that is still being written', () => {
    const list = [...pair('q1', 'a1'), message('user', 'q2'), message('assistant', 'half', { state: 'streaming' })];
    saveChat(list);
    expect(loadChat().map((m) => m.text)).toEqual(['q1', 'a1', 'q2']);
  });
  it('does not throw when the storage refuses', () => {
    // happy-dom's own storage cannot be made to throw through its prototype: the global is replaced
    const refuse = (name: string) => () => {
      throw new DOMException('refused', name);
    };
    const setItem = vi.fn(refuse('QuotaExceededError'));
    const getItem = vi.fn(refuse('SecurityError'));
    const removeItem = vi.fn(refuse('SecurityError'));
    vi.stubGlobal('sessionStorage', { getItem, setItem, removeItem });
    expect(() => saveChat(pair('q', 'a'))).not.toThrow();
    expect(loadChat()).toEqual([]);
    expect(() => clearChat()).not.toThrow();
    expect([setItem, getItem, removeItem].map((fn) => fn.mock.calls.length)).toEqual([1, 1, 1]);
  });
});

describe('turnsFor', () => {
  const texts = (list: ChatMessage[], question: string) => turnsFor(list, question).map((turn) => `${turn.role}:${turn.text}`);
  it('is the question alone for a new conversation', () => {
    expect(turnsFor([], 'first')).toEqual([{ role: 'user', text: 'first' }]);
  });
  it('sends the finished questions and answers before the new question', () => {
    expect(texts([...pair('q1', 'a1'), ...pair('q2', 'a2')], 'q3')).toEqual(['user:q1', 'assistant:a1', 'user:q2', 'assistant:a2', 'user:q3']);
  });
  it('leaves out an answer that was cut, failed or is still being written, and its question', () => {
    const list = [
      ...pair('q1', 'a1'),
      ...pair('q2', 'half an answer', { state: 'cut' }),
      ...pair('q3', '', { state: 'cut' }),
      message('user', 'q4'),
      ...pair('q5', 'a5'),
      ...pair('q6', 'writing', { state: 'streaming' }),
    ];
    expect(texts(list, 'q7')).toEqual(['user:q1', 'assistant:a1', 'user:q5', 'assistant:a5', 'user:q7']);
  });
  it('starts with a question also when the list begins with an answer', () => {
    expect(texts([message('assistant', 'orphan'), ...pair('q1', 'a1')], 'q2')).toEqual(['user:q1', 'assistant:a1', 'user:q2']);
  });
  it('sends the newest six turns', () => {
    const list = [1, 2, 3, 4, 5].flatMap((i) => pair(`q${i}`, `a${i}`));
    expect(texts(list, 'new')).toEqual(['user:q3', 'assistant:a3', 'user:q4', 'assistant:a4', 'user:q5', 'assistant:a5', 'user:new']);
  });
  it('cuts an answer to 1,500 characters', () => {
    const turns = turnsFor(pair('q', 'x'.repeat(4000)), 'new');
    expect(turns[1]?.text).toHaveLength(1500);
  });
  it('never ends a cut answer or question in half a character', () => {
    // the emoji is two UTF-16 units: unit 1,500 of the answer is its first half
    const answer = `${'x'.repeat(1499)}😀${'y'.repeat(100)}`;
    const turns = turnsFor(pair('q', answer), 'new');
    expect(turns[1]?.text).toBe('x'.repeat(1499));
    expect(JSON.parse(JSON.stringify(turns[1]?.text))).toBe(turns[1]?.text);
    const question = `${'q'.repeat(CHAT.maxQuestionChars - 1)}😀 more`;
    expect(turnsFor(pair(question, 'a'), 'new')[0]?.text).toBe('q'.repeat(CHAT.maxQuestionChars - 1));
    // a pair that fits is kept whole
    expect(turnsFor(pair('q', `${'x'.repeat(1498)}😀`), 'new')[1]?.text).toBe(`${'x'.repeat(1498)}😀`);
  });
  it('drops the oldest turns until the earlier ones have 4,000 characters at most', () => {
    const list = [...pair('a'.repeat(500), 'b'.repeat(1500)), ...pair('c'.repeat(500), 'd'.repeat(1500)), ...pair('e'.repeat(400), 'f'.repeat(1500))];
    const turns = turnsFor(list, 'new');
    expect(turns.map((turn) => turn.text[0])).toEqual(['c', 'd', 'e', 'f', 'n']);
    expect(turns.slice(0, -1).reduce((sum, turn) => sum + turn.text.length, 0)).toBeLessThanOrEqual(CHAT.maxHistoryChars);
  });
  it('builds a request the server takes, whatever the history holds', () => {
    const long = Array.from({ length: 12 }, (_, i) => pair('q'.repeat(500), 'a'.repeat(3000 + i))).flat();
    for (const list of [[], pair('q', 'a'), long, [message('assistant', 'orphan'), ...long]]) {
      const turns = turnsFor(list, 'x'.repeat(CHAT.maxQuestionChars));
      expect(parseChatRequest({ lang: 'ko', turns })).not.toBeNull();
      expect(turns.at(-1)).toEqual({ role: 'user', text: 'x'.repeat(CHAT.maxQuestionChars) });
    }
  });
});
