import { cleanup, fireEvent, render } from '@testing-library/react';
import { act } from 'react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PresenceResponse } from '@spot-monitor/shared';
import { resetBrowser } from '../testing/dom.js';

const NOW = 1_797_675_600;
const numbers = (active: number, total: number, since: number | null = NOW - 3 * 86_400): PresenceResponse => ({ active, total, since, asOf: NOW, windowSec: 90 });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(0)));
const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

async function mount(answer: () => Response, lang?: 'en', wait = true) {
  vi.resetModules();
  resetBrowser('/');
  if (lang) localStorage.setItem('sm.lang', lang);
  vi.stubGlobal('fetch', async () => answer());
  const [{ Visitors }, time] = await Promise.all([import('./Visitors.js'), import('../app/time.js')]);
  const view = render(
    <div>
      <Visitors />
      <button type="button" data-outside="">outside</button>
    </div>,
  );
  if (wait) {
    await settle();
    await settle();
  }
  const box = view.container.querySelector<HTMLDetailsElement>('details[data-visitors]')!;
  return { ...view, box, summary: box.querySelector('summary')!, clock: (at: number) => time.clockTime(lang ?? 'ko', at), date: (at: number) => time.absoluteTime(at) };
}

beforeAll(() => void vi.useFakeTimers());
beforeEach(() => void vi.setSystemTime(NOW * 1000));
afterAll(() => void vi.useRealTimers());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Visitors', () => {
  it('shows how many browsers are on the site now and how many have ever been, in the digits of the language', async () => {
    const { box, summary } = await mount(() => json(numbers(3, 12_345)));
    expect(box.dataset['visitors']).toBe('ok');
    expect(summary.querySelector('[data-active]')?.textContent).toBe('3');
    expect(summary.querySelector('[data-total]')?.textContent).toBe('12,345');
    expect(summary.textContent).toContain('현재 접속');
    expect(summary.textContent).toContain('누적 방문');
    expect(box.open).toBe(false);
  });

  it('says it is checking before the first answer, without a number', async () => {
    const { box, summary } = await mount(() => json(numbers(3, 9)), undefined, false);
    expect(box.dataset['visitors']).toBe('loading');
    expect(summary.textContent).toBe('방문 집계 확인 중');
    expect(summary.querySelector('[data-active]')).toBeNull();
  });

  it('says the count cannot be read, and shows no number in its place', async () => {
    const { box, summary } = await mount(() => json({ error: 'presence-unavailable' }, 503));
    expect(box.dataset['visitors']).toBe('failed');
    expect(summary.textContent).toBe('방문 집계 확인 불가');
    expect(box.textContent).not.toMatch(/\d+명|NaN|undefined|null/);
  });

  it('keeps the last numbers with the time they were read when a later try fails', async () => {
    let fail = false;
    const { box, summary, clock } = await mount(() => (fail ? json({ error: 'presence-unavailable' }, 503) : json(numbers(3, 9))));
    fail = true;
    await pass(30_000);
    expect(box.dataset['visitors']).toBe('stale');
    expect(summary.querySelector('[data-active]')?.textContent).toBe('3');
    expect(summary.querySelector('[data-stale]')?.textContent).toBe(`마지막 확인 ${clock(NOW)}`);
  });

  it('says, when opened, what is counted, since when and when it was last read', async () => {
    const { box, summary, date, clock } = await mount(() => json(numbers(3, 9)));
    fireEvent.click(summary);
    box.open = true;
    fireEvent(box, new Event('toggle'));
    const note = box.querySelector<HTMLElement>('[data-visitors-note]')!;
    expect(note.textContent).toContain('집계 기준');
    expect(note.textContent).toContain('현재 접속은 최근 90초 안에 신호를 보낸 브라우저 수입니다');
    expect(note.textContent).toContain('누적 방문은 이 사이트의 쿠키로 구분한 브라우저 수입니다');
    // what the cookie is used for, and what stays in the browser
    expect(note.querySelector('[data-cookie]')?.textContent).toBe('쿠키 sm_visitor는 방문 집계와 챗봇, 예측 설명의 사용 한도 확인에만 씁니다. 관심 타입, 언어, 테마 설정은 이 브라우저에만 저장합니다');
    expect(note.querySelector('[data-since]')?.textContent).toBe(date(NOW - 3 * 86_400));
    expect(note.querySelector('[data-checked]')?.textContent).toBe(clock(NOW));
  });

  it("shows '-' for the start of the count before a first visitor was counted", async () => {
    const { box } = await mount(() => json(numbers(0, 0, null)));
    expect(box.querySelector('[data-since]')?.textContent).toBe('-');
  });

  it('closes on Escape, with the focus back on its summary, and on a press outside', async () => {
    const { box, summary, container } = await mount(() => json(numbers(3, 9)));
    box.open = true;
    fireEvent(box, new Event('toggle'));
    fireEvent.keyDown(box, { key: 'Escape' });
    expect(box.open).toBe(false);
    expect(document.activeElement).toBe(summary);

    box.open = true;
    fireEvent(box, new Event('toggle'));
    fireEvent.pointerDown(box.querySelector('[data-visitors-note]')!);
    expect(box.open).toBe(true);
    fireEvent.pointerDown(container.querySelector('[data-outside]')!);
    expect(box.open).toBe(false);
  });

  it('speaks English', async () => {
    const { box, summary } = await mount(() => json(numbers(1_234, 56_789)), 'en');
    expect(summary.textContent).toContain('Online now');
    expect(summary.textContent).toContain('Total visitors');
    expect(summary.querySelector('[data-total]')?.textContent).toBe('56,789');
    expect(box.querySelector('[data-visitors-note]')?.textContent).toContain('Online now counts the browsers that signalled in the last 90 seconds');
  });
});
