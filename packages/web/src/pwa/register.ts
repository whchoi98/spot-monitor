import { registerSW } from 'virtual:pwa-register';
import { reloadResource } from '../app/useResource.js';
import { DATA_CACHE } from './swConfig.js';

export interface UpdateState {
  /** A new version of the app is installed and waits for the page to reload. */
  available: boolean;
}

const NONE: UpdateState = Object.freeze({ available: false });
const WAITING: UpdateState = Object.freeze({ available: true });

let state: UpdateState = NONE;
let registered = false;
/** the notice is shown once: after it was closed it stays closed for this page */
let dismissed = false;
let activate: ((reloadPage?: boolean) => Promise<void>) | null = null;
const listeners = new Set<() => void>();

function setState(next: UpdateState): void {
  if (next === state) return;
  state = next;
  for (const notify of listeners) notify();
}

export function updateState(): UpdateState {
  return state;
}

export function subscribeUpdate(notify: () => void): () => void {
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
}

/** Switches to the waiting version and reloads the page into it. */
export function applyUpdate(): void {
  void activate?.(true);
}

export function dismissUpdate(): void {
  dismissed = true;
  setState(NONE);
}

/** Workbox posts this when the answer it fetched behind a cached one differs from the cached one. */
function onWorkerMessage(event: Event): void {
  const data: unknown = (event as MessageEvent).data;
  if (!data || typeof data !== 'object') return;
  const { type, meta, payload } = data as { type?: unknown; meta?: unknown; payload?: { cacheName?: unknown; updatedURL?: unknown } };
  if (type !== 'CACHE_UPDATED' || meta !== 'workbox-broadcast-update' || payload?.cacheName !== DATA_CACHE) return;
  if (typeof payload.updatedURL !== 'string') return;
  let url: URL;
  try {
    url = new URL(payload.updatedURL);
  } catch {
    return;
  }
  // the newer answer is in the cache now: asking again shows it without waiting for the next refresh
  if (url.origin === location.origin) reloadResource(url.pathname + url.search);
}

/**
 * Registers the service worker of the built app, once. A new version is reported through
 * updateState() and never takes over by itself. The browser's own install banner is kept away:
 * installing stays in the browser's menu.
 */
export function registerPwa(): void {
  if (registered || !('serviceWorker' in navigator)) return;
  registered = true;
  activate = registerSW({
    onNeedRefresh() {
      if (!dismissed) setState(WAITING);
    },
  });
  navigator.serviceWorker.addEventListener('message', onWorkerMessage);
  window.addEventListener('beforeinstallprompt', (event) => event.preventDefault());
}

/** Removes the stored API answers, so that nothing of a session stays in the browser after sign-out. */
export async function clearDataCache(): Promise<void> {
  try {
    if (typeof caches !== 'undefined') await caches.delete(DATA_CACHE);
  } catch {
    // storage is refused or gone: there is nothing to remove
  }
}
