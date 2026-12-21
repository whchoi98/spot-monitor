import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { REGIONS, type ChatEvent, type ChatRef, type ChatRequest } from '@spot-monitor/shared';
import type { AskResult } from './chatClient.js';
import { CHAT_STORE_KEY, turnsFor, type ChatMessage } from './chatStore.js';
import { useChat, type AskFn, type AskOutcome } from './useChat.js';

interface Call {
  request: ChatRequest;
  signal: AbortSignal;
  emit(e: ChatEvent): void;
  end(result: AskResult): void;
}

/** An `askChat` the test drives: every question waits until the test sends its events and ends it. */
function fakeAsk(): { ask: AskFn; calls: Call[] } {
  const calls: Call[] = [];
  const ask: AskFn = (request, o) =>
    new Promise<AskResult>((resolve) => {
      calls.push({ request, signal: o.signal, emit: (e) => o.onEvent(e), end: resolve });
    });
  return { ask, calls };
}

const REF: ChatRef = { kind: 'type', type: 'g6e.xlarge', region: REGIONS[0]!.short };
const QUESTION = '서울 최저 가격';
const shape = (list: ChatMessage[]) => list.map((m) => [m.role, m.text, m.state]);
const stored = (): unknown => JSON.parse(sessionStorage.getItem(CHAT_STORE_KEY) ?? 'null');

function start(lang: 'ko' | 'en' = 'ko') {
  const fake = fakeAsk();
  const hook = renderHook(() => useChat(lang, fake.ask));
  /** asks and returns what the question ended with, once it has */
  const ask = (question: string): Promise<AskOutcome> => {
    let outcome!: Promise<AskOutcome>;
    act(() => {
      outcome = hook.result.current.ask(question);
    });
    return outcome;
  };
  const emit = (call: number, ...events: ChatEvent[]) => {
    act(() => {
      for (const e of events) fake.calls[call]!.emit(e);
    });
  };
  const end = async (call: number, result: AskResult) => {
    await act(async () => {
      fake.calls[call]!.end(result);
      await Promise.resolve();
    });
  };
  return { ...fake, ...hook, ask, emit, end };
}

beforeEach(() => {
  sessionStorage.clear();
});
afterEach(() => {
  cleanup();
});

describe('useChat', () => {
  it('adds the question and an empty answer and joins the pieces of the answer into one', async () => {
    const chat = start();
    const outcome = chat.ask(QUESTION);
    expect(chat.result.current.busy).toBe(true);
    expect(shape(chat.result.current.messages)).toEqual([
      ['user', QUESTION, 'done'],
      ['assistant', '', 'streaming'],
    ]);
    expect(chat.calls[0]!.request).toEqual({ lang: 'ko', turns: [{ role: 'user', text: QUESTION }] });

    chat.emit(0, { event: 'status', phase: 'start' }, { event: 'delta', text: '가장 ' }, { event: 'delta', text: '싼 타입은 ' }, { event: 'delta', text: 'g6e.xlarge입니다' });
    expect(chat.result.current.messages[1]!.text).toBe('가장 싼 타입은 g6e.xlarge입니다');
    expect(chat.result.current.messages).toHaveLength(2);

    chat.emit(0, { event: 'done', stop: 'end', dataAt: null, calls: 1 });
    await chat.end(0, { ok: true });
    expect(await outcome).toBe('answered');
    expect(chat.result.current.busy).toBe(false);
    expect(chat.result.current.notice).toBeNull();
    expect(shape(chat.result.current.messages)).toEqual([
      ['user', QUESTION, 'done'],
      ['assistant', '가장 싼 타입은 g6e.xlarge입니다', 'done'],
    ]);
  });

  it('attaches the references and the collection time to that answer, names it as finished and stores the conversation', async () => {
    const chat = start();
    void chat.ask(QUESTION);
    expect(stored()).toEqual([expect.objectContaining({ role: 'user', text: QUESTION })]);
    chat.emit(0, { event: 'status', phase: 'start' }, { event: 'delta', text: '답' }, { event: 'ref', ref: REF });
    expect(chat.result.current.finishedId).toBeNull();
    chat.emit(0, { event: 'done', stop: 'end', dataAt: 1_797_675_000, calls: 2 });
    await chat.end(0, { ok: true });

    const answer = chat.result.current.messages[1]!;
    expect(answer.refs).toEqual([REF]);
    expect(answer.dataAt).toBe(1_797_675_000);
    expect(chat.result.current.finishedId).toBe(answer.id);
    expect(stored()).toEqual(chat.result.current.messages);
    expect(new Set(chat.result.current.messages.map((m) => m.id)).size).toBe(2);
  });

  it('sends the language of the screen and the finished turns before the question', async () => {
    const chat = start('en');
    void chat.ask('first');
    chat.emit(0, { event: 'status', phase: 'start' }, { event: 'delta', text: 'one' }, { event: 'done', stop: 'end', dataAt: null, calls: 1 });
    await chat.end(0, { ok: true });
    expect(chat.result.current.finishedId).not.toBeNull();
    void chat.ask('  second  ');
    // the answer before is no longer the one that has just been finished
    expect(chat.result.current.finishedId).toBeNull();
    expect(chat.calls[1]!.request).toEqual({
      lang: 'en',
      turns: [
        { role: 'user', text: 'first' },
        { role: 'assistant', text: 'one' },
        { role: 'user', text: 'second' },
      ],
    });
  });

  it('empties the answer after an error in the stream, says why and keeps that question out of the next one', async () => {
    const chat = start();
    const outcome = chat.ask(QUESTION);
    chat.emit(0, { event: 'status', phase: 'start' }, { event: 'delta', text: '이 답은 ' }, { event: 'ref', ref: REF });
    await chat.end(0, { ok: false, reason: 'refused', retryAfterSec: null });

    expect(await outcome).toBe('failed');
    expect(chat.result.current.busy).toBe(false);
    expect(shape(chat.result.current.messages)).toEqual([
      ['user', QUESTION, 'done'],
      ['assistant', '', 'cut'],
    ]);
    expect(chat.result.current.messages[1]!.refs).toEqual([]);
    expect(chat.result.current.notice).toEqual({ key: 'chat.error.refused', reason: 'refused', retryAt: null });
    expect(chat.result.current.finishedId).toBeNull();
    expect(turnsFor(chat.result.current.messages, '다음 질문')).toEqual([{ role: 'user', text: '다음 질문' }]);
    expect(stored()).toEqual(chat.result.current.messages);
  });

  it('takes a question the server refused before the stream out of the list and says when it can be sent again', async () => {
    const chat = start();
    const before = Math.floor(Date.now() / 1000);
    const outcome = chat.ask(QUESTION);
    await chat.end(0, { ok: false, reason: 'rate-limited', retryAfterSec: 120 });

    expect(await outcome).toBe('refused');
    expect(chat.result.current.messages).toEqual([]);
    expect(stored()).toEqual([]);
    const notice = chat.result.current.notice!;
    expect(notice.key).toBe('chat.error.rate-limited');
    expect(notice.retryAt).toBeGreaterThanOrEqual(before + 120);
    expect(notice.retryAt).toBeLessThanOrEqual(Math.floor(Date.now() / 1000) + 120);

    // the next question clears what the last one left
    void chat.ask(QUESTION);
    expect(chat.result.current.notice).toBeNull();
  });

  it('drops the words written before every tool of an answer: what follows the last one is the answer', async () => {
    const chat = start();
    void chat.ask(QUESTION);
    chat.emit(0, { event: 'status', phase: 'start' }, { event: 'delta', text: '확인해 보겠습니다. ' });
    expect(chat.result.current.messages[1]!.text).toBe('확인해 보겠습니다. ');
    chat.emit(0, { event: 'status', phase: 'tool', tool: 'search_instances' });
    expect(chat.result.current.messages[1]!.text).toBe('');
    chat.emit(0, { event: 'ref', ref: REF }, { event: 'status', phase: 'answer' }, { event: 'delta', text: '하나 더 확인하겠습니다. ' });
    expect(chat.result.current.messages[1]!.text).toBe('하나 더 확인하겠습니다. ');
    chat.emit(0, { event: 'status', phase: 'tool', tool: 'get_instance' });
    expect(chat.result.current.messages[1]!.text).toBe('');
    chat.emit(0, { event: 'status', phase: 'answer' }, { event: 'delta', text: '끝.' }, { event: 'done', stop: 'end', dataAt: null, calls: 3 });
    await chat.end(0, { ok: true });
    // on the screen, in the tab's storage and in the earlier turns of the next question
    expect(shape(chat.result.current.messages)).toEqual([['user', QUESTION, 'done'], ['assistant', '끝.', 'done']]);
    expect(chat.result.current.messages[1]!.refs).toEqual([REF]);
    expect(JSON.stringify(stored())).not.toContain('확인하겠습니다');
    void chat.ask('다음 질문');
    expect(chat.calls[1]!.request.turns).toEqual([{ role: 'user', text: QUESTION }, { role: 'assistant', text: '끝.' }, { role: 'user', text: '다음 질문' }]);
  });

  it('says what the answer waits for and nothing once it has ended', async () => {
    const chat = start();
    expect(chat.result.current.step).toBeNull();
    void chat.ask(QUESTION);
    expect(chat.result.current.step).toBeNull();
    chat.emit(0, { event: 'status', phase: 'start' });
    expect(chat.result.current.step).toEqual({ phase: 'start', tool: null });
    chat.emit(0, { event: 'status', phase: 'tool', tool: 'get_history' });
    expect(chat.result.current.step).toEqual({ phase: 'tool', tool: 'get_history' });
    chat.emit(0, { event: 'status', phase: 'tool' });
    expect(chat.result.current.step).toEqual({ phase: 'tool', tool: null });
    chat.emit(0, { event: 'status', phase: 'answer' }, { event: 'delta', text: '답' }, { event: 'done', stop: 'end', dataAt: null, calls: 2 });
    await chat.end(0, { ok: true });
    expect(chat.result.current.step).toBeNull();
  });

  it('keeps the text of an answer that ran out of length and marks it as cut', async () => {
    const chat = start();
    const outcome = chat.ask(QUESTION);
    chat.emit(0, { event: 'status', phase: 'start' }, { event: 'delta', text: '긴 답의 앞부분' }, { event: 'done', stop: 'max_tokens', dataAt: 1_797_675_000, calls: 1 });
    await chat.end(0, { ok: true });

    expect(await outcome).toBe('answered');
    expect(shape(chat.result.current.messages)[1]).toEqual(['assistant', '긴 답의 앞부분', 'cut']);
    expect(chat.result.current.messages[1]!.dataAt).toBe(1_797_675_000);
    expect(chat.result.current.notice).toBeNull();
    expect(turnsFor(chat.result.current.messages, '다음')).toEqual([{ role: 'user', text: '다음' }]);
  });

  it('stops the question through its signal and leaves the answer as cut', async () => {
    const chat = start();
    const outcome = chat.ask(QUESTION);
    chat.emit(0, { event: 'status', phase: 'start' }, { event: 'delta', text: '여기까지' });
    expect(chat.calls[0]!.signal.aborted).toBe(false);
    act(() => chat.result.current.stop());

    expect(chat.calls[0]!.signal.aborted).toBe(true);
    expect(chat.result.current.busy).toBe(false);
    expect(chat.result.current.step).toBeNull();
    expect(shape(chat.result.current.messages)[1]).toEqual(['assistant', '여기까지', 'cut']);
    expect(stored()).toEqual(chat.result.current.messages);

    // what arrives after the stop changes nothing
    chat.emit(0, { event: 'delta', text: ' 더' });
    await chat.end(0, { ok: false, reason: 'unavailable', retryAfterSec: null });
    expect(await outcome).toBe('stopped');
    expect(shape(chat.result.current.messages)[1]).toEqual(['assistant', '여기까지', 'cut']);
    expect(chat.result.current.notice).toBeNull();
    // stopping twice is nothing
    act(() => chat.result.current.stop());
    expect(chat.result.current.messages).toHaveLength(2);
  });

  it('empties the list and the stored conversation, also while an answer is being written', async () => {
    const chat = start();
    void chat.ask(QUESTION);
    chat.emit(0, { event: 'status', phase: 'start' }, { event: 'delta', text: '답' }, { event: 'done', stop: 'end', dataAt: null, calls: 1 });
    await chat.end(0, { ok: true });
    const second = chat.ask('둘째');
    chat.emit(1, { event: 'status', phase: 'start' }, { event: 'delta', text: '쓰는 중' });
    expect(sessionStorage.getItem(CHAT_STORE_KEY)).not.toBeNull();

    act(() => chat.result.current.reset());
    expect(chat.result.current.messages).toEqual([]);
    expect(chat.result.current.busy).toBe(false);
    expect(chat.result.current.finishedId).toBeNull();
    expect(chat.calls[1]!.signal.aborted).toBe(true);
    expect(sessionStorage.getItem(CHAT_STORE_KEY)).toBeNull();

    chat.emit(1, { event: 'delta', text: ' 더' });
    await chat.end(1, { ok: false, reason: 'unavailable', retryAfterSec: null });
    expect(await second).toBe('stopped');
    expect(chat.result.current.messages).toEqual([]);
    expect(sessionStorage.getItem(CHAT_STORE_KEY)).toBeNull();
  });

  it('ignores a second question while an answer is being written, an empty one and one that is too long', async () => {
    const chat = start();
    void chat.ask(QUESTION);
    expect(await chat.ask('둘째')).toBe('ignored');
    expect(chat.calls).toHaveLength(1);
    expect(chat.result.current.messages).toHaveLength(2);

    chat.emit(0, { event: 'status', phase: 'start' }, { event: 'delta', text: '답' }, { event: 'done', stop: 'end', dataAt: null, calls: 1 });
    await chat.end(0, { ok: true });
    expect(await chat.ask('   ')).toBe('ignored');
    expect(await chat.ask('가'.repeat(501))).toBe('ignored');
    expect(chat.calls).toHaveLength(1);
    void chat.ask('가'.repeat(500));
    expect(chat.calls).toHaveLength(2);
  });

  it('starts from the stored conversation', () => {
    const list: ChatMessage[] = [
      { id: 'q1', role: 'user', text: '앞 질문', refs: [], dataAt: null, state: 'done' },
      { id: 'a1', role: 'assistant', text: '앞 답', refs: [REF], dataAt: 1_797_675_000, state: 'done' },
    ];
    sessionStorage.setItem(CHAT_STORE_KEY, JSON.stringify(list));
    const chat = start();
    expect(chat.result.current.messages).toEqual(list);
    // an answer that was stored is not one that has just been finished
    expect(chat.result.current.finishedId).toBeNull();
    void chat.ask('새 질문');
    expect(chat.calls[0]!.request.turns).toEqual([
      { role: 'user', text: '앞 질문' },
      { role: 'assistant', text: '앞 답' },
      { role: 'user', text: '새 질문' },
    ]);
  });

  it('stops the question when the screen that asked it goes away', () => {
    const chat = start();
    void chat.ask(QUESTION);
    chat.unmount();
    expect(chat.calls[0]!.signal.aborted).toBe(true);
  });
});
