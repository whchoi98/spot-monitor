import { useEffect, useState } from 'react';
import type { PresenceResponse } from '@spot-monitor/shared';

export const PRESENCE_PATH = '/api/presence';
/** How often a page in view says it is still open. The server counts a browser for 90 seconds after a signal. */
export const PRESENCE_BEAT_MS = 30_000;
/** Signals refused in a row for want of a cookie, after which the browser is taken to keep none. */
const COOKIELESS_AFTER = 2;
/** The header a page of another site cannot add to a request without this server's leave. */
const OWN_HEADER = 'x-spot-monitor';

export interface PresenceState {
  /** loading: no answer yet. ok: the numbers are current. stale: the last try failed and the numbers are older. failed: never read. */
  state: 'loading' | 'ok' | 'stale' | 'failed';
  data: PresenceResponse | null;
  /** when the numbers were last read, epoch seconds on the clock of this browser */
  checkedAt: number | null;
}

type Result = { kind: 'numbers'; data: PresenceResponse } | { kind: 'no-visitor' } | { kind: 'failed' };

const FAILED: Result = { kind: 'failed' };
const count = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const time = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/** The answer as numbers, or null when a field is not what the screen can show. */
function parse(body: unknown): PresenceResponse | null {
  if (!body || typeof body !== 'object') return null;
  const { active, total, since, asOf, windowSec } = body as Record<string, unknown>;
  if (!count(active) || !count(total) || !time(asOf) || !count(windowSec) || (since !== null && !time(since))) return null;
  return { active, total, since, asOf, windowSec };
}

async function ask(method: 'GET' | 'POST'): Promise<Result> {
  try {
    const headers: Record<string, string> = { accept: 'application/json' };
    if (method === 'POST') headers[OWN_HEADER] = '1';
    const response = await fetch(PRESENCE_PATH, { method, headers, credentials: 'same-origin', cache: 'no-store' });
    if (!response.ok) {
      if (method !== 'POST' || response.status !== 400) return FAILED;
      const body: unknown = await response.json().catch(() => null);
      return body && typeof body === 'object' && (body as { error?: unknown }).error === 'no-visitor' ? { kind: 'no-visitor' } : FAILED;
    }
    const data = parse(await response.json());
    return data ? { kind: 'numbers', data } : FAILED;
  } catch {
    // the network is down, or the answer is not JSON
    return FAILED;
  }
}

const inView = (): boolean => document.visibilityState !== 'hidden' && navigator.onLine;

/**
 * How many browsers are on the site now and how many have ever been. A read hands this browser
 * its cookie; after that the page signals every 30 seconds while it is in view and online, and
 * each signal answers with the numbers. A browser that keeps no cookie only reads. Offline the
 * numbers on screen are marked as older.
 */
export function usePresence(): PresenceState {
  const [state, setState] = useState<PresenceState>({ state: 'loading', data: null, checkedAt: null });

  useEffect(() => {
    let stopped = false;
    let busy = false;
    // start: no read has succeeded. signal: the browser has a cookie. read: it keeps none.
    let mode: 'start' | 'signal' | 'read' = 'start';
    let refused = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const take = (result: Result): boolean => {
      if (stopped) return false;
      if (result.kind === 'numbers') {
        setState({ state: 'ok', data: result.data, checkedAt: Math.floor(Date.now() / 1000) });
        return true;
      }
      // numbers that were read stay on screen, marked as older; numbers never read are not made up
      setState((last) => ({ state: last.data ? 'stale' : 'failed', data: last.data, checkedAt: last.checkedAt }));
      return false;
    };

    const round = async (): Promise<void> => {
      if (busy || stopped) return;
      busy = true;
      try {
        if (mode !== 'signal') {
          if (!take(await ask('GET')) || mode === 'read') return;
          mode = 'signal';
        }
        const beat = await ask('POST');
        if (beat.kind !== 'no-visitor') {
          if (beat.kind === 'numbers') refused = 0;
          take(beat);
          return;
        }
        // the server does not know the cookie (it ran out, or the browser dropped it): a read hands out a new one
        refused++;
        take(await ask('GET'));
        if (refused >= COOKIELESS_AFTER) mode = 'read';
      } finally {
        busy = false;
      }
    };

    const schedule = (): void => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (inView()) void round();
        schedule();
      }, PRESENCE_BEAT_MS);
    };
    // back in view or back online: say so at once, and count the 30 seconds from here
    const resume = (): void => {
      if (stopped || !inView()) return;
      void round();
      schedule();
    };

    // offline nothing is asked: what is on screen is no longer current, and "loading" would promise an answer
    const pause = (): void => void take(FAILED);

    if (inView()) void round();
    else if (!navigator.onLine) pause();
    schedule();
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('online', resume);
    window.addEventListener('offline', pause);
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('online', resume);
      window.removeEventListener('offline', pause);
    };
  }, []);

  return state;
}
