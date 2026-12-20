import { useCallback, useSyncExternalStore } from 'react';
import { getJson, UnauthorizedError } from './api.js';

export interface Resource<T> {
  /** The last answer that loaded. It stays while a later refresh fails. */
  data: T | null;
  /** Why the last attempt failed; null after a success. */
  error: Error | null;
  /** When `data` was loaded, in epoch seconds. */
  loadedAt: number | null;
  /** The last attempt did not reach the server at all. */
  offline: boolean;
}

interface Entry {
  state: Resource<unknown>;
  /** each component using the path, with the refresh interval it asked for */
  users: Map<() => void, number | undefined>;
  timer: ReturnType<typeof setInterval> | null;
  timerMs: number | null;
  loading: boolean;
}

const EMPTY: Resource<never> = Object.freeze({ data: null, error: null, loadedAt: null, offline: false });
/** A component that mounts sooner than this after a load reuses the answer without asking again. */
const REUSE_SEC = 5;

const entries = new Map<string, Entry>();
/** Set by an unauthorized answer: the page is leaving for the login, so nothing is requested any more. */
let stopped = false;

const nowSec = (): number => Math.floor(Date.now() / 1000);

function load(path: string, entry: Entry): void {
  if (entry.loading || stopped) return;
  entry.loading = true;
  getJson<unknown>(path)
    .then(
      (data) => {
        entry.state = { data, error: null, loadedAt: nowSec(), offline: false };
      },
      (reason: unknown) => {
        const error = reason instanceof Error ? reason : new Error(String(reason));
        if (error instanceof UnauthorizedError) stopAll();
        // fetch rejects with a TypeError when the request never got an answer; an error status is an answer
        entry.state = { ...entry.state, error, offline: error instanceof TypeError };
      },
    )
    .finally(() => {
      entry.loading = false;
      for (const notify of entry.users.keys()) notify();
    });
}

function stopAll(): void {
  stopped = true;
  for (const entry of entries.values()) {
    if (entry.timer != null) clearInterval(entry.timer);
    entry.timer = null;
    entry.timerMs = null;
  }
}

/** One timer per path, at the shortest interval any of its users asked for. */
function retime(path: string, entry: Entry): void {
  let ms: number | null = null;
  for (const wanted of entry.users.values()) {
    if (wanted != null && wanted > 0 && (ms == null || wanted < ms)) ms = wanted;
  }
  if (stopped || ms === entry.timerMs) return;
  if (entry.timer != null) clearInterval(entry.timer);
  entry.timerMs = ms;
  entry.timer =
    ms == null
      ? null
      : setInterval(() => {
          if (document.visibilityState !== 'hidden') load(path, entry);
        }, ms);
}

function attach(path: string, notify: () => void, refreshMs: number | undefined): () => void {
  let entry = entries.get(path);
  if (!entry) {
    entry = { state: EMPTY, users: new Map(), timer: null, timerMs: null, loading: false };
    entries.set(path, entry);
  }
  const used = entry;
  used.users.set(notify, refreshMs);
  retime(path, used);
  const { loadedAt } = used.state;
  if (loadedAt == null || nowSec() - loadedAt >= REUSE_SEC) load(path, used);
  return () => {
    used.users.delete(notify);
    retime(path, used);
  };
}

/** Asks again now, for a "try again" button. */
export function reloadResource(path: string): void {
  const entry = entries.get(path);
  if (entry) load(path, entry);
}

function reloadUsed(onlyTimed: boolean): void {
  for (const [path, entry] of entries) {
    if (entry.users.size > 0 && (!onlyTimed || entry.timerMs != null)) load(path, entry);
  }
}

// back online: everything on screen may be stale; back in view: the timers were skipped while hidden
window.addEventListener('online', () => reloadUsed(false));
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') reloadUsed(true);
});

/**
 * A JSON resource of the API, shared by every component that names the same path:
 * one request, one cached answer, one refresh timer. A null path loads nothing.
 */
export function useResource<T>(path: string | null, opts: { refreshMs?: number } = {}): Resource<T> {
  const { refreshMs } = opts;
  const subscribe = useCallback(
    (notify: () => void) => (path == null ? () => {} : attach(path, notify, refreshMs)),
    [path, refreshMs],
  );
  const getSnapshot = useCallback(() => (path == null ? EMPTY : (entries.get(path)?.state ?? EMPTY)), [path]);
  return useSyncExternalStore(subscribe, getSnapshot) as Resource<T>;
}
