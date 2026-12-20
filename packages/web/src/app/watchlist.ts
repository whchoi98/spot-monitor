import { useSyncExternalStore } from 'react';

/** The types the user marked, in this browser only: the app has no account data to keep them in. */
export const WATCH_KEY = 'sm.watch';
export const WATCH_MAX = 200;
/** longer than any instance type name; keeps a damaged value from filling the list */
const NAME_MAX = 64;

export interface Watchlist {
  /** in the order they were added, the oldest first */
  types: readonly string[];
  has(type: string): boolean;
  toggle(type: string): void;
}

/** The type names of a stored value. Anything that is not a list of names gives an empty list. */
function parse(stored: string | null): string[] {
  if (stored == null) return [];
  let value: unknown;
  try {
    value = JSON.parse(stored);
  } catch {
    return [];
  }
  if (!Array.isArray(value)) return [];
  const names = new Set<string>();
  for (const item of value) {
    if (typeof item === 'string' && item.length > 0 && item.length <= NAME_MAX) names.add(item);
  }
  return [...names].slice(-WATCH_MAX);
}

function read(): string[] {
  try {
    return parse(localStorage.getItem(WATCH_KEY));
  } catch {
    // storage is refused (private mode): the list lives for this page only
    return [];
  }
}

let types: string[] = read();
const listeners = new Set<() => void>();

function toggle(type: string): void {
  types = types.includes(type) ? types.filter((t) => t !== type) : [...types, type].slice(-WATCH_MAX);
  try {
    localStorage.setItem(WATCH_KEY, JSON.stringify(types));
  } catch {
    // storage is refused or full: the change still holds for this page
  }
  publish();
}

function snapshotOf(): Watchlist {
  const current = types;
  const set = new Set(current);
  return { types: current, has: (type) => set.has(type), toggle };
}

let snapshot = snapshotOf();

function publish(): void {
  snapshot = snapshotOf();
  for (const notify of listeners) notify();
}

// a change made in another tab of this app
window.addEventListener('storage', (event) => {
  if (event.key !== WATCH_KEY) return;
  types = parse(event.newValue);
  publish();
});

function subscribe(notify: () => void): () => void {
  listeners.add(notify);
  return () => listeners.delete(notify);
}

export function useWatchlist(): Watchlist {
  return useSyncExternalStore(subscribe, () => snapshot);
}
