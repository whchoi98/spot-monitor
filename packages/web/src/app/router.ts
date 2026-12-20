import { useMemo, useSyncExternalStore } from 'react';
import type { MouseEvent } from 'react';

export interface NavigateOptions {
  /** Replace the current history entry instead of adding one. */
  replace?: boolean;
}

export interface Route {
  /** '/' is the status screen, '/collect' the collection status. Without a trailing slash. */
  path: string;
  query: URLSearchParams;
  navigate(to: string, opts?: NavigateOptions): void;
  /** Changes the named query values and keeps the rest; null or '' removes a value. */
  setQuery(patch: Record<string, string | null>, opts?: NavigateOptions): void;
}

const listeners = new Set<() => void>();

function currentUrl(): string {
  return location.pathname + location.search;
}

function subscribe(notify: () => void): () => void {
  listeners.add(notify);
  window.addEventListener('popstate', notify);
  return () => {
    listeners.delete(notify);
    window.removeEventListener('popstate', notify);
  };
}

export function navigate(to: string, opts: NavigateOptions = {}): void {
  if (to === currentUrl()) return;
  if (opts.replace) history.replaceState(null, '', to);
  else history.pushState(null, '', to);
  for (const notify of listeners) notify();
}

export function setQuery(patch: Record<string, string | null>, opts: NavigateOptions = {}): void {
  const params = new URLSearchParams(location.search);
  for (const [key, value] of Object.entries(patch)) {
    if (value == null || value === '') params.delete(key);
    else params.set(key, value);
  }
  const search = params.toString();
  navigate(location.pathname + (search ? `?${search}` : ''), opts);
}

export function useRoute(): Route {
  const url = useSyncExternalStore(subscribe, currentUrl);
  return useMemo(() => {
    const mark = url.indexOf('?');
    const pathname = mark < 0 ? url : url.slice(0, mark);
    return {
      path: pathname.replace(/\/+$/, '') || '/',
      query: new URLSearchParams(mark < 0 ? '' : url.slice(mark + 1)),
      navigate,
      setQuery,
    };
  }, [url]);
}

/** Props for an <a> that changes the route without loading the page; a modified click keeps the browser's behavior. */
export function routeLink(to: string): { href: string; onClick(event: MouseEvent<HTMLAnchorElement>): void } {
  return {
    href: to,
    onClick(event) {
      if (event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      navigate(to);
    },
  };
}
