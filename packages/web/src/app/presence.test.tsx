import { cleanup, render } from '@testing-library/react';
import { act } from 'react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PresenceResponse } from '@spot-monitor/shared';
import { resetBrowser } from '../testing/dom.js';
import type { PresenceState } from './presence.js';

const NOW = 1_797_675_600;
const PATH = '/api/presence';
const numbers = (active: number, total: number): PresenceResponse => ({ active, total, since: NOW - 86_400, asOf: NOW, windowSec: 90 });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

interface Call {
  method: string;
  path: string;
  headers: Record<string, string>;
}
type Answer = (call: Call) => Response;

/** Answers every request with `answer` and keeps what was asked. */
function stubFetch(answer: Answer): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const call: Call = { method: init.method ?? 'GET', path: String(input), headers: Object.fromEntries(new Headers(init.headers).entries()) };
    calls.push(call);
    return answer(call);
  });
  return calls;
}

function setOnline(online: boolean): void {
  Object.defineProperty(window.navigator, 'onLine', { value: online, configurable: true });
  window.dispatchEvent(new Event(online ? 'online' : 'offline'));
}
function setVisible(visible: boolean): void {
  Object.defineProperty(document, 'visibilityState', { value: visible ? 'visible' : 'hidden', configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
}

const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(0)));
const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

async function mount(answer: Answer) {
  vi.resetModules();
  resetBrowser('/');
  const calls = stubFetch(answer);
  const { usePresence } = await import('./presence.js');
  const seen: { current: PresenceState | null } = { current: null };
  function Host() {
    seen.current = usePresence();
    return null;
  }
  const view = render(<Host />);
  await settle();
  await settle();
  return { ...view, calls, state: () => seen.current as PresenceState, methods: () => calls.map((c) => c.method) };
}

beforeAll(() => void vi.useFakeTimers());
beforeEach(() => void vi.setSystemTime(NOW * 1000));
afterAll(() => void vi.useRealTimers());
afterEach(() => {
  cleanup();
  setOnline(true);
  setVisible(true);
  vi.unstubAllGlobals();
});

describe('usePresence', () => {
  it('reads the numbers on start, signals at once and then every 30 seconds', async () => {
    let beats = 0;
    const { calls, state, methods } = await mount((call) => (call.method === 'POST' ? json(numbers(2 + ++beats, 10)) : json(numbers(2, 9))));
    expect(methods()).toEqual(['GET', 'POST']);
    expect(calls.every((call) => call.path === PATH)).toBe(true);
    // the header a page of another site cannot send
    expect(calls[1]?.headers['x-spot-monitor']).toBe('1');
    expect(state()).toMatchObject({ state: 'ok', data: numbers(3, 10), checkedAt: NOW });

    await pass(29_000);
    expect(methods()).toEqual(['GET', 'POST']);
    await pass(1_000);
    expect(methods()).toEqual(['GET', 'POST', 'POST']);
    expect(state()).toMatchObject({ state: 'ok', data: numbers(4, 10), checkedAt: NOW + 30 });
  });

  it('is loading before the first answer', async () => {
    vi.resetModules();
    resetBrowser('/');
    stubFetch(() => json(numbers(1, 1)));
    const { usePresence } = await import('./presence.js');
    const seen: PresenceState[] = [];
    function Host() {
      seen.push(usePresence());
      return null;
    }
    render(<Host />);
    expect(seen[0]).toEqual({ state: 'loading', data: null, checkedAt: null });
  });

  it('sends no signal while the page is hidden, and signals at once when it is in view again', async () => {
    const { methods } = await mount(() => json(numbers(2, 9)));
    setVisible(false);
    await pass(90_000);
    expect(methods()).toEqual(['GET', 'POST']);
    setVisible(true);
    await settle();
    expect(methods()).toEqual(['GET', 'POST', 'POST']);
    // and from then on every 30 seconds again
    await pass(30_000);
    expect(methods()).toEqual(['GET', 'POST', 'POST', 'POST']);
  });

  it('sends no signal while the browser is offline, and signals at once when it is back', async () => {
    const { methods } = await mount(() => json(numbers(2, 9)));
    setOnline(false);
    await pass(60_000);
    expect(methods()).toEqual(['GET', 'POST']);
    setOnline(true);
    await settle();
    expect(methods()).toEqual(['GET', 'POST', 'POST']);
  });

  it('says that the count cannot be read when the page starts offline, without asking, and reads it once the browser is online', async () => {
    Object.defineProperty(window.navigator, 'onLine', { value: false, configurable: true });
    const { state, methods } = await mount((call) => json(numbers(call.method === 'POST' ? 2 : 1, 5)));
    expect(methods()).toEqual([]);
    // not "loading": nothing is on its way
    expect(state()).toEqual({ state: 'failed', data: null, checkedAt: null });

    setOnline(true);
    await settle();
    await settle();
    expect(methods()).toEqual(['GET', 'POST']);
    expect(state()).toMatchObject({ state: 'ok', data: numbers(2, 5) });
  });

  it('marks the numbers as older the moment the browser goes offline', async () => {
    const { state, methods } = await mount(() => json(numbers(2, 9)));
    expect(state().state).toBe('ok');
    setOnline(false);
    await settle();
    expect(state()).toMatchObject({ state: 'stale', data: numbers(2, 9), checkedAt: NOW });
    expect(methods()).toEqual(['GET', 'POST']);
  });

  it('keeps the last numbers and says they are old when a signal fails, and is ok again when one succeeds', async () => {
    let fail = false;
    const { state } = await mount(() => (fail ? json({ error: 'presence-unavailable' }, 503) : json(numbers(2, 9))));
    fail = true;
    await pass(30_000);
    expect(state()).toMatchObject({ state: 'stale', data: numbers(2, 9), checkedAt: NOW });
    fail = false;
    await pass(30_000);
    expect(state()).toMatchObject({ state: 'ok', data: numbers(2, 9), checkedAt: NOW + 60 });
  });

  it('says so when the numbers were never read, and keeps trying', async () => {
    let fail = true;
    const { state, methods } = await mount(() => (fail ? json({ error: 'presence-unavailable' }, 503) : json(numbers(2, 9))));
    expect(state()).toEqual({ state: 'failed', data: null, checkedAt: null });
    // nothing to signal with: no cookie was handed out
    expect(methods()).toEqual(['GET']);
    fail = false;
    await pass(30_000);
    expect(methods()).toEqual(['GET', 'GET', 'POST']);
    expect(state().state).toBe('ok');
  });

  it('is failed, not thrown, when the network is down', async () => {
    const { state } = await mount(() => {
      throw new TypeError('Failed to fetch');
    });
    expect(state()).toEqual({ state: 'failed', data: null, checkedAt: null });
  });

  it('asks for a cookie again when the server does not know the visitor', async () => {
    let known = true;
    const { methods, state } = await mount((call) => (call.method === 'POST' && !known ? json({ error: 'no-visitor' }, 400) : json(numbers(2, 9))));
    known = false;
    await pass(30_000);
    // the signal was refused: a read hands out a new cookie, and the numbers stay good
    expect(methods()).toEqual(['GET', 'POST', 'POST', 'GET']);
    expect(state().state).toBe('ok');
    known = true;
    await pass(30_000);
    expect(methods()).toEqual(['GET', 'POST', 'POST', 'GET', 'POST']);
  });

  it('only reads once the browser has kept no cookie twice in a row', async () => {
    const { methods, state } = await mount((call) => (call.method === 'POST' ? json({ error: 'no-visitor' }, 400) : json(numbers(2, 9))));
    // start: read, signal refused, read again
    expect(methods()).toEqual(['GET', 'POST', 'GET']);
    await pass(30_000);
    expect(methods()).toEqual(['GET', 'POST', 'GET', 'POST', 'GET']);
    await pass(30_000);
    // no more signals: the numbers are still read
    expect(methods()).toEqual(['GET', 'POST', 'GET', 'POST', 'GET', 'GET']);
    expect(state()).toMatchObject({ state: 'ok', data: numbers(2, 9) });
  });

  it('does not take numbers that are not numbers', async () => {
    const { state } = await mount(() => json({ active: '3', total: 9, since: null, asOf: NOW, windowSec: 90 }));
    expect(state()).toEqual({ state: 'failed', data: null, checkedAt: null });
  });

  it('stops when it is no longer on screen', async () => {
    const { unmount, methods } = await mount(() => json(numbers(2, 9)));
    unmount();
    await pass(120_000);
    setVisible(false);
    setVisible(true);
    await settle();
    expect(methods()).toEqual(['GET', 'POST']);
  });
});
