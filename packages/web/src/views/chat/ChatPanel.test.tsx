import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_FIND, REGIONS, type ChatEvent, type ChatRef, type ChatRequest } from '@spot-monitor/shared';
import { resetBrowser, stubApi, stubMedia } from '../../testing/dom.js';
import type { AskResult } from './chatClient.js';
import { refHref } from './chatRefs.js';
import type { AskFn } from './useChat.js';

interface Call {
  request: ChatRequest;
  signal: AbortSignal;
  emit(e: ChatEvent): void;
  end(result: AskResult): void;
}

const WIDE = '(min-width: 1100px)';
const OPEN_KEY = 'sm.chat.open';
const QUESTION = '서울 최저 가격';
const HANGUL = /[\u3131-\uD79D]/;
const SEOUL = REGIONS.find((r) => r.code === 'ap-northeast-2')!;
const TYPE_REF: ChatRef = { kind: 'type', type: 'g6e.xlarge', region: SEOUL.short };
const FIND_REF: ChatRef = { kind: 'find', filters: { ...DEFAULT_FIND, regions: [SEOUL.code], sort: 'price', sel: ['g6e.xlarge'] } };
const STATUS = {
  now: 1_797_675_600,
  jobs: [],
  scores: { active: 1, pending: 0, skipped: 0, total: 1, intervalSec: 1800, lastLimitErrAt: null, gpuAllActiveAt: null },
};

const settle = async () => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
};

async function mount(opts: { lang?: 'ko' | 'en'; wide?: boolean; open?: boolean; status?: unknown; stored?: unknown } = {}) {
  vi.resetModules();
  resetBrowser('/');
  sessionStorage.clear();
  if (opts.open !== false) sessionStorage.setItem(OPEN_KEY, '1');
  if (opts.stored !== undefined) sessionStorage.setItem('sm.chat', JSON.stringify(opts.stored));
  if (opts.lang) localStorage.setItem('sm.lang', opts.lang);
  stubMedia((query) => query === WIDE && opts.wide !== false);
  const asked = stubApi(opts.status === undefined ? {} : { '/api/status': opts.status });
  // an `askChat` the test drives: every question waits until the test sends its events and ends it
  const calls: Call[] = [];
  const ask: AskFn = (request, o) =>
    new Promise<AskResult>((resolve) => {
      calls.push({ request, signal: o.signal, emit: (e) => o.onEvent(e), end: resolve });
    });
  const { ChatPanel } = await import('./ChatPanel.js');
  const view = render(<ChatPanel ask={ask} />);
  await settle();
  const emit = (call: number, ...events: ChatEvent[]) => {
    act(() => {
      for (const e of events) calls[call]!.emit(e);
    });
  };
  const end = async (call: number, result: AskResult = { ok: true }) => {
    await act(async () => {
      calls[call]!.end(result);
      await Promise.resolve();
    });
  };
  /** one whole answer to the question that was asked last */
  const answer = async (text: string, extra: ChatEvent[] = [], dataAt: number | null = null) => {
    const call = calls.length - 1;
    emit(call, { event: 'status', phase: 'start' }, { event: 'delta', text }, ...extra, { event: 'done', stop: 'end', dataAt, calls: 1 });
    await end(call);
  };
  return { ...view, asked, calls, emit, end, answer };
}

const panel = () => document.querySelector<HTMLElement>('[data-chat-panel]');
const box = () => document.querySelector<HTMLTextAreaElement>('textarea[name="chat"]')!;
const type = (text: string) => fireEvent.change(box(), { target: { value: text } });
const enter = (init: Record<string, unknown> = {}) => fireEvent.keyDown(box(), { key: 'Enter', ...init });
const messages = (role: 'user' | 'assistant') => [...document.querySelectorAll<HTMLElement>(`[data-chat-msg="${role}"]`)];
const live = () => screen.getByRole('status');
const send = (text: string) => {
  type(text);
  enter();
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  Object.defineProperty(window.navigator, 'onLine', { value: true, configurable: true });
  document.documentElement.removeAttribute('data-chat');
});

describe('ChatPanel', () => {
  it('shows nothing while it is closed', async () => {
    const closed = await mount({ open: false });
    expect(panel()).toBeNull();
    expect(document.documentElement.hasAttribute('data-chat')).toBe(false);
    // and asks nothing: whether the chatbot is on matters once the panel is open
    expect(closed.asked).toEqual([]);
    cleanup();
    const open = await mount();
    expect(open.asked).toEqual(['/api/status']);
  });

  it('has a title, a way to start over and to close, and says where the question goes', async () => {
    await mount();
    expect(screen.getByRole('heading', { level: 2, name: '챗봇' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '새 대화' })).toBeTruthy();
    const text = panel()!.textContent ?? '';
    expect(text).toContain('Amazon Bedrock');
    expect(text).toContain('이 브라우저에만');
    expect(text).toContain('개인 정보');

    fireEvent.click(screen.getByRole('button', { name: '챗봇 닫기' }));
    expect(panel()).toBeNull();
    expect(sessionStorage.getItem(OPEN_KEY)).toBeNull();
  });

  it('is a column next to the content on a wide screen and a dialog over the whole screen on a narrow one', async () => {
    await mount({ wide: true });
    expect(panel()!.getAttribute('role')).toBe('complementary');
    expect(panel()!.hasAttribute('aria-modal')).toBe(false);
    expect(panel()!.getAttribute('aria-labelledby')).toBe(screen.getByRole('heading', { level: 2 }).id);
    expect(document.documentElement.getAttribute('data-chat')).toBe('docked');
    cleanup();
    expect(document.documentElement.hasAttribute('data-chat')).toBe(false);

    await mount({ wide: false });
    expect(panel()!.getAttribute('role')).toBe('dialog');
    expect(panel()!.getAttribute('aria-modal')).toBe('true');
    expect(document.documentElement.getAttribute('data-chat')).toBe('modal');
  });

  it('closes with Escape as a dialog and stays open as a column', async () => {
    await mount({ wide: true });
    fireEvent.keyDown(box(), { key: 'Escape' });
    expect(panel()).not.toBeNull();
    cleanup();

    await mount({ wide: false });
    // a composition uses the key itself
    fireEvent.keyDown(box(), { key: 'Escape', isComposing: true, keyCode: 229 });
    expect(panel()).not.toBeNull();
    const notPrevented = fireEvent.keyDown(box(), { key: 'Escape' });
    expect(notPrevented).toBe(false);
    expect(panel()).toBeNull();
  });

  it('shows four example questions while there is no message and sends the one that is pressed', async () => {
    const chat = await mount();
    const examples = [...document.querySelectorAll<HTMLButtonElement>('[data-chat-example]')];
    expect(examples).toHaveLength(4);
    expect(new Set(examples.map((b) => b.textContent)).size).toBe(4);
    const text = examples[1]!.textContent!;
    fireEvent.click(examples[1]!);

    expect(chat.calls).toHaveLength(1);
    expect(chat.calls[0]!.request).toEqual({ lang: 'ko', turns: [{ role: 'user', text }] });
    expect(messages('user').map((m) => m.textContent)).toEqual([`질문 ${text}`]);
    expect(document.querySelector('[data-chat-example]')).toBeNull();
  });

  it('sends with Enter, but not during a composition and not with Shift', async () => {
    const chat = await mount();
    type(QUESTION);
    fireEvent.compositionStart(box());
    enter();
    expect(chat.calls).toHaveLength(0);
    fireEvent.compositionEnd(box());
    // the Enter that ends a composition still carries the mark of one
    enter({ keyCode: 229 });
    enter({ shiftKey: true });
    expect(chat.calls).toHaveLength(0);
    expect(box().value).toBe(QUESTION);

    const notPrevented = enter();
    expect(notPrevented).toBe(false);
    expect(chat.calls).toHaveLength(1);
    expect(chat.calls[0]!.request.turns).toEqual([{ role: 'user', text: QUESTION }]);
    expect(box().value).toBe('');
  });

  it('sends with its button, which stops the answer while one is being written', async () => {
    const chat = await mount();
    const button = screen.getByRole('button', { name: '전송' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    type('   ');
    expect(button.disabled).toBe(true);
    type(QUESTION);
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    expect(chat.calls).toHaveLength(1);
    // the focus goes back to the input: the button it was on has turned into another one
    expect(document.activeElement).toBe(box());

    const stop = screen.getByRole('button', { name: '중지' }) as HTMLButtonElement;
    expect(stop.disabled).toBe(false);
    expect(screen.queryByRole('button', { name: '전송' })).toBeNull();
    // what is typed meanwhile waits
    type('다음 질문');
    enter();
    expect(chat.calls).toHaveLength(1);
    chat.emit(0, { event: 'status', phase: 'start' }, { event: 'delta', text: '여기까지' });
    fireEvent.click(stop);

    expect(chat.calls[0]!.signal.aborted).toBe(true);
    expect(screen.getByRole('button', { name: '전송' })).toBeTruthy();
    expect(messages('assistant')[0]!.textContent).toContain('여기까지');
    expect(document.querySelector('[data-chat-cut]')?.textContent).toBe('답변이 중간에 끊겼습니다');
    expect(box().value).toBe('다음 질문');
  });

  it('takes 500 characters and no more, and counts down from 450', async () => {
    await mount();
    expect(box().maxLength).toBe(500);
    type('가'.repeat(449));
    expect(document.querySelector('[data-chat-left]')).toBeNull();
    type('가'.repeat(450));
    expect(document.querySelector('[data-chat-left]')?.textContent).toBe('남은 글자 50자');
    type('가'.repeat(501));
    expect(box().value).toHaveLength(500);
    expect(document.querySelector('[data-chat-left]')?.textContent).toBe('남은 글자 0자');
  });

  it('tells a screen reader that the answer is being written and reads the whole answer once it is done', async () => {
    const chat = await mount();
    expect(live().textContent).toBe('');
    send(QUESTION);
    expect(live().textContent).toBe('답변 작성 중');
    chat.emit(0, { event: 'status', phase: 'start' }, { event: 'delta', text: '가장 싼 ' }, { event: 'delta', text: '타입은 g6e.xlarge입니다' });
    expect(live().textContent).toBe('답변 작성 중');
    chat.emit(0, { event: 'done', stop: 'end', dataAt: null, calls: 1 });
    await chat.end(0);
    expect(live().textContent).toBe('가장 싼 타입은 g6e.xlarge입니다');
    // the list itself is not read as it grows
    expect(panel()!.querySelector('[aria-live]')).toBeNull();
    expect(panel()!.querySelector('[role="log"]')).toBeNull();

    send('둘째 질문');
    expect(live().textContent).toBe('답변 작성 중');
  });

  it('reads no answer from a conversation that was stored', async () => {
    await mount({
      stored: [
        { id: 'q1', role: 'user', text: '앞 질문', refs: [], dataAt: null, state: 'done' },
        { id: 'a1', role: 'assistant', text: '앞 답', refs: [], dataAt: null, state: 'done' },
      ],
    });
    expect(messages('assistant')[0]!.textContent).toContain('앞 답');
    expect(live().textContent).toBe('');
  });

  it('shows what the answer waits for while it is being written', async () => {
    const chat = await mount();
    send(QUESTION);
    const step = () => document.querySelector('[data-chat-step]')?.textContent;
    expect(step()).toBe('질문 확인 중');
    chat.emit(0, { event: 'status', phase: 'start' }, { event: 'delta', text: '찾아보겠습니다' });
    expect(step()).toBe('질문 확인 중');
    chat.emit(0, { event: 'status', phase: 'tool', tool: 'search_instances' });
    expect(step()).toBe('조건에 맞는 타입 검색 중');
    // the words before the first tool are not part of the answer
    expect(messages('assistant')[0]!.textContent).not.toContain('찾아보겠습니다');
    chat.emit(0, { event: 'status', phase: 'tool' });
    expect(step()).toBe('데이터 조회 중');
    chat.emit(0, { event: 'status', phase: 'answer' });
    expect(step()).toBe('답변 작성 중');
    chat.emit(0, { event: 'delta', text: '답' }, { event: 'done', stop: 'end', dataAt: null, calls: 2 });
    await chat.end(0);
    expect(step()).toBeUndefined();
  });

  it('turns the input off while the browser is offline and says why', async () => {
    Object.defineProperty(window.navigator, 'onLine', { value: false, configurable: true });
    const chat = await mount();
    expect(box().disabled).toBe(true);
    expect(document.querySelector('[data-chat-reason]')?.textContent).toBe('오프라인이어서 질문을 보낼 수 없습니다');
    expect(box().getAttribute('aria-describedby')).toContain(document.querySelector('[data-chat-reason]')!.id);
    const example = document.querySelector<HTMLButtonElement>('[data-chat-example]')!;
    expect(example.disabled).toBe(true);
    fireEvent.click(example);
    expect(chat.calls).toHaveLength(0);

    Object.defineProperty(window.navigator, 'onLine', { value: true, configurable: true });
    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    expect(box().disabled).toBe(false);
    expect(document.querySelector('[data-chat-reason]')).toBeNull();
  });

  it('turns the input off when the status says the chatbot is off, and when the server says so to a question', async () => {
    await mount({ status: { ...STATUS, chat: { enabled: false, day: '2026-12-21', questions: 0, limit: 2000, calls: 0 } } });
    await vi.waitFor(() => expect(box().disabled).toBe(true));
    expect(document.querySelector('[data-chat-reason]')?.textContent).toBe('챗봇이 꺼져 있습니다');
    cleanup();

    const chat = await mount({ status: { ...STATUS, chat: { enabled: true, day: '2026-12-21', questions: 0, limit: 2000, calls: 0 } } });
    expect(box().disabled).toBe(false);
    send(QUESTION);
    await chat.end(0, { ok: false, reason: 'chat-off', retryAfterSec: null });
    expect(box().disabled).toBe(true);
    expect(document.querySelector('[data-chat-reason]')?.textContent).toBe('챗봇이 꺼져 있습니다');
    // said once, not twice
    expect(document.querySelector('[data-chat-error]')).toBeNull();
  });

  it('says so when the server takes no question now, with the time it will, and keeps the question in the input', async () => {
    const chat = await mount();
    send(QUESTION);
    expect(box().value).toBe('');
    await chat.end(0, { ok: false, reason: 'rate-limited', retryAfterSec: 120 });

    const error = document.querySelector<HTMLElement>('[data-chat-error]')!;
    expect(error.getAttribute('role')).toBe('alert');
    expect(error.textContent).toMatch(/^질문이 너무 잦습니다\. .+ 이후에 다시 보낼 수 있습니다$/);
    expect(error.textContent).toMatch(/\d{1,2}:\d{2}/);
    expect(box().value).toBe(QUESTION);
    expect(document.querySelector('[data-chat-msg]')).toBeNull();
    expect(document.querySelectorAll('[data-chat-example]')).toHaveLength(4);

    // the next question takes the line away
    enter();
    expect(document.querySelector('[data-chat-error]')).toBeNull();
    expect(chat.calls).toHaveLength(2);
  });

  it('leaves what was typed meanwhile in the input when a question is refused', async () => {
    const chat = await mount();
    send(QUESTION);
    type('그 사이에 쓴 글');
    await chat.end(0, { ok: false, reason: 'busy', retryAfterSec: null });
    expect(box().value).toBe('그 사이에 쓴 글');
    expect(document.querySelector('[data-chat-error]')?.textContent).toBe('앞의 질문에 답하는 중이거나 이용자가 많습니다. 잠시 뒤에 다시 보내 주세요');
  });

  it('says why an answer failed in the stream and shows the answer as cut, without its text', async () => {
    const chat = await mount();
    send(QUESTION);
    chat.emit(0, { event: 'status', phase: 'start' }, { event: 'delta', text: '쓰다 만 답' });
    await chat.end(0, { ok: false, reason: 'timeout', retryAfterSec: null });

    expect(document.querySelector('[data-chat-error]')?.textContent).toBe('답변이 제한 시간 안에 끝나지 않았습니다. 질문을 나누어 다시 보내 주세요');
    expect(messages('user')).toHaveLength(1);
    expect(messages('assistant')[0]!.textContent).not.toContain('쓰다 만 답');
    expect(document.querySelector('[data-chat-cut]')).not.toBeNull();
    expect(box().value).toBe('');
    expect(live().textContent).toBe('');
  });

  it('shows the collection time and a link to each place the answer read', async () => {
    const chat = await mount({ wide: true });
    send(QUESTION);
    const refs: ChatEvent[] = [
      { event: 'ref', ref: FIND_REF },
      { event: 'ref', ref: TYPE_REF },
      { event: 'ref', ref: { kind: 'forecast', type: 'g6e.xlarge', region: SEOUL.code } },
      { event: 'ref', ref: FIND_REF },
    ];
    chat.emit(0, { event: 'status', phase: 'start' }, { event: 'delta', text: '답' }, ...refs);
    // while the answer is being written it has no line under it
    expect(document.querySelector('a[data-chat-ref]')).toBeNull();
    chat.emit(0, { event: 'done', stop: 'end', dataAt: 1_797_675_000, calls: 2 });
    await chat.end(0);

    const links = [...document.querySelectorAll<HTMLAnchorElement>('a[data-chat-ref]')];
    expect(links.map((a) => a.getAttribute('href'))).toEqual([refHref(FIND_REF), refHref(TYPE_REF)]);
    expect(links.every((a) => a.getAttribute('href')!.startsWith('/'))).toBe(true);
    expect(links.map((a) => a.textContent)).toEqual(['표에서 보기', 'g6e.xlarge 타입 화면']);
    const at = document.querySelector('[data-chat-at]')!;
    expect(at.textContent).toMatch(/^데이터 수집 시각 /);
    expect(at.querySelector('time')?.getAttribute('datetime')).toBe(new Date(1_797_675_000 * 1000).toISOString());

    // the column stays open next to the screen the link opens
    const notPrevented = fireEvent.click(links[1]!);
    expect(notPrevented).toBe(false);
    expect(location.pathname + location.search).toBe(refHref(TYPE_REF));
    expect(panel()).not.toBeNull();
  });

  it('tells two links to a table apart by a number', async () => {
    const chat = await mount();
    send(QUESTION);
    const other: ChatRef = { kind: 'find', filters: { ...DEFAULT_FIND, regions: [SEOUL.code], sort: 'score' } };
    await chat.answer('답', [
      { event: 'ref', ref: FIND_REF },
      { event: 'ref', ref: other },
    ]);
    expect([...document.querySelectorAll('a[data-chat-ref]')].map((a) => a.textContent)).toEqual(['표에서 보기 1', '표에서 보기 2']);
  });

  it('closes over the screen a link opens when it covers the whole screen, and leaves a modified click to the browser', async () => {
    const chat = await mount({ wide: false });
    send(QUESTION);
    await chat.answer('답', [{ event: 'ref', ref: TYPE_REF }]);
    const link = document.querySelector<HTMLAnchorElement>('a[data-chat-ref]')!;
    const keep = (event: Event) => event.preventDefault(); // keeps the test page where it is
    link.addEventListener('click', keep);
    fireEvent.click(link, { ctrlKey: true });
    link.removeEventListener('click', keep);
    expect(location.pathname).toBe('/');
    expect(panel()).not.toBeNull();

    fireEvent.click(link);
    expect(location.pathname + location.search).toBe(refHref(TYPE_REF));
    expect(panel()).toBeNull();
  });

  it('shows the text of an answer as text', async () => {
    const chat = await mount();
    send(QUESTION);
    await chat.answer('<b>x</b> <img src=x onerror=alert(1)>\n둘째 줄');
    const answer = messages('assistant')[0]!;
    expect(answer.textContent).toContain('<b>x</b> <img src=x onerror=alert(1)>\n둘째 줄');
    expect(answer.querySelector('b, img')).toBeNull();
  });

  it('marks an answer that ran out of length as cut and keeps its text', async () => {
    const chat = await mount();
    send(QUESTION);
    chat.emit(0, { event: 'status', phase: 'start' }, { event: 'delta', text: '긴 답의 앞부분' }, { event: 'done', stop: 'max_tokens', dataAt: null, calls: 1 });
    await chat.end(0);
    expect(messages('assistant')[0]!.textContent).toContain('긴 답의 앞부분');
    expect(document.querySelector('[data-chat-cut]')?.textContent).toBe('답변이 중간에 끊겼습니다');
    expect(document.querySelector('[data-chat-error]')).toBeNull();
  });

  it('starts over with the button for a new conversation', async () => {
    const chat = await mount();
    send(QUESTION);
    await chat.answer('답');
    expect(document.querySelectorAll('[data-chat-msg]')).toHaveLength(2);
    const again = screen.getByRole('button', { name: '새 대화' });
    again.focus(); // as a press does: the focus leaves the input
    fireEvent.click(again);
    expect(document.querySelector('[data-chat-msg]')).toBeNull();
    expect(document.querySelectorAll('[data-chat-example]')).toHaveLength(4);
    expect(sessionStorage.getItem('sm.chat')).toBeNull();
    expect(live().textContent).toBe('');
    expect(document.activeElement).toBe(box());
  });

  it('has no Hangul on the English screen', async () => {
    const chat = await mount({ lang: 'en', wide: false });
    expect(panel()!.outerHTML).not.toMatch(HANGUL);
    expect(screen.getByRole('button', { name: 'Close chatbot' })).toBeTruthy();
    send('a'.repeat(460));
    chat.emit(0, { event: 'status', phase: 'start' }, { event: 'status', phase: 'tool', tool: 'get_history' });
    expect(panel()!.outerHTML).not.toMatch(HANGUL);
    expect(chat.calls[0]!.request.lang).toBe('en');
    chat.emit(0, { event: 'status', phase: 'answer' }, { event: 'delta', text: 'The cheapest type is g6e.xlarge' }, { event: 'ref', ref: TYPE_REF }, { event: 'ref', ref: FIND_REF });
    chat.emit(0, { event: 'done', stop: 'max_tokens', dataAt: 1_797_675_000, calls: 2 });
    await chat.end(0);
    expect(panel()!.outerHTML).not.toMatch(HANGUL);
    expect(document.querySelector('[data-chat-at]')?.textContent).toMatch(/^Data collected at /);

    send('again');
    await chat.end(1, { ok: false, reason: 'daily-limit', retryAfterSec: 3600 });
    type('b'.repeat(470));
    expect(document.querySelector('[data-chat-error]')?.textContent).toMatch(/It can be sent again after /);
    expect(document.querySelector('[data-chat-left]')?.textContent).toBe('Characters left: 30');
    expect(panel()!.outerHTML).not.toMatch(HANGUL);
  });
});
